import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { SERVICE_CONFIG, type ReconciliationConfig } from '@ibanking/runtime/config';
import { ReconcileTerminalsHandler } from '../../application/commands/reconcile-terminals/reconcile-terminals.handler';

@Injectable()
export class ReconciliationRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ReconciliationRunner.name);
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private inFlightPromise: Promise<void> | null = null;
  private lastKnownCursor: string | null = null;

  constructor(
    @Inject(SERVICE_CONFIG)
    private readonly config: ReconciliationConfig,
    private readonly reconcileHandler: ReconcileTerminalsHandler,
  ) {}

  onApplicationBootstrap() {
    this.start();
  }

  async onApplicationShutdown() {
    await this.stop();
  }

  start() {
    if (this.timer) return;
    this.logger.log(
      `Starting periodic reconciliation runner (interval: ${this.config.RECONCILIATION_INTERVAL_MS}ms)`,
    );
    this.timer = setInterval(() => {
      void this.runCycle();
    }, this.config.RECONCILIATION_INTERVAL_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.logger.log('Stopped periodic reconciliation runner');
    }
    if (this.inFlightPromise) {
      await this.inFlightPromise.catch(() => {});
      this.inFlightPromise = null;
    }
  }

  async runCycle(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    const cycle = (async () => {
      try {
        const summary = await this.reconcileHandler.runScheduledCycle(
          'periodic-reconciliation-worker',
          this.lastKnownCursor,
        );
        if (summary.nextCursor !== null) {
          this.lastKnownCursor = summary.nextCursor;
        }
      } catch (err) {
        this.logger.warn(
          `Reconciliation cycle encountered error: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        this.isRunning = false;
      }
    })();

    this.inFlightPromise = cycle;
    await cycle;
  }
}
