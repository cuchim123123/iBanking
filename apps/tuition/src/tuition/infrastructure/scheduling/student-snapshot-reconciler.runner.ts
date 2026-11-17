import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import {
  ReconcileStudentSnapshotsCommand,
  ReconcileStudentSnapshotsHandler,
} from '../../application/commands';

const WATERMARK_OVERLAP_MS = 60_000;

@Injectable()
export class StudentSnapshotReconcilerRunner
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(StudentSnapshotReconcilerRunner.name);
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private lastSuccessfulSyncMs: number | undefined;

  constructor(
    @Inject(SERVICE_CONFIG) private readonly config: TuitionConfig,
    private readonly reconcileHandler: ReconcileStudentSnapshotsHandler,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.STUDENT_SYNC_ENABLED) {
      this.logger.log(
        'Scheduled student snapshot reconciliation disabled (STUDENT_SYNC_ENABLED=false).',
      );
      return;
    }

    // Trigger an initial catch-up pull right after boot (non-blocking) and schedule periodic pulls.
    void this.runOnce();
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.config.STUDENT_SYNC_INTERVAL_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  async runOnce(): Promise<void> {
    if (this.inFlight) {
      return this.inFlight;
    }

    const work = this.executeSync().finally(() => {
      this.inFlight = undefined;
    });
    this.inFlight = work;
    return work;
  }

  private async executeSync(): Promise<void> {
    const syncStartedMs = Date.now();
    const updatedAfter =
      this.lastSuccessfulSyncMs !== undefined
        ? new Date(Math.max(0, this.lastSuccessfulSyncMs - WATERMARK_OVERLAP_MS)).toISOString()
        : undefined;

    try {
      const result = await this.reconcileHandler.execute(
        new ReconcileStudentSnapshotsCommand(updatedAfter),
      );
      if (result.kind === 'student_service_unavailable') {
        this.logger.warn(
          'Scheduled student snapshot reconciliation skipped: Student service unavailable.',
        );
        return;
      }
      this.lastSuccessfulSyncMs = syncStartedMs;
      if (result.applied > 0) {
        this.logger.log(
          `Reconciled ${result.applied}/${result.fetched} student snapshot(s) (${result.staleSkipped} stale/unchanged).`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Scheduled student snapshot reconciliation failed: ${message}`);
    }
  }
}
