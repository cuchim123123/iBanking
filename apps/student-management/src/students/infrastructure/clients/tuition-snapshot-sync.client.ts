import { Inject, Injectable, Logger } from '@nestjs/common';
import type { StudentProfile } from '@ibanking/contracts/student';
import { SERVICE_CONFIG, type StudentConfig } from '@ibanking/runtime/config';
import type { TuitionSnapshotSyncPort } from '../../application/ports/external/tuition-snapshot-sync.port';

@Injectable()
export class TuitionSnapshotSyncClient implements TuitionSnapshotSyncPort {
  private readonly logger = new Logger(TuitionSnapshotSyncClient.name);

  constructor(@Inject(SERVICE_CONFIG) private readonly config: StudentConfig) {}

  async pushSnapshots(profiles: StudentProfile[]): Promise<{ delivered: boolean }> {
    if (!this.config.TUITION_BASE_URL || profiles.length === 0) {
      return { delivered: true };
    }

    try {
      const url = new URL('/internal/v1/student-snapshots/sync', this.config.TUITION_BASE_URL);
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ students: profiles }),
        signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
        redirect: 'error',
      });

      if (!response.ok) {
        await response.body?.cancel();
        this.logger.warn(
          `Tuition snapshot push failed with HTTP ${response.status} for ${profiles.length} student(s); scheduled reconciliation will catch up.`,
        );
        return { delivered: false };
      }

      await response.body?.cancel();
      return { delivered: true };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Tuition snapshot push error for ${profiles.length} student(s) (${detail}); scheduled reconciliation will catch up.`,
      );
      return { delivered: false };
    }
  }
}
