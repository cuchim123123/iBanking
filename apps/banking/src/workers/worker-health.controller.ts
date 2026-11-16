import { Controller, Get, Inject, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Postgres } from '@ibanking/runtime/postgres';

export const WORKER_READINESS_CHECK = Symbol('WORKER_READINESS_CHECK');
export const WORKER_DB_PING = Symbol('WORKER_DB_PING');

@Controller('health')
export class WorkerHealthController {
  constructor(
    @Optional()
    private readonly db?: Postgres,
    @Optional()
    @Inject(WORKER_READINESS_CHECK)
    private readonly checkWorkerReady?: () => boolean,
    @Optional()
    @Inject(WORKER_DB_PING)
    private readonly pingDatabase?: () => Promise<void>,
  ) {}

  @Get('live')
  live(): { ok: true } {
    return { ok: true };
  }

  @Get('ready')
  async ready(): Promise<{ ok: true; ready: true }> {
    try {
      if (this.pingDatabase) {
        await this.pingDatabase();
      } else if (this.db) {
        await this.db.ping();
      } else {
        throw new Error('No database health ping configured');
      }
    } catch {
      throw new ServiceUnavailableException({ ok: false, ready: false, reason: 'database' });
    }

    if (this.checkWorkerReady && !this.checkWorkerReady()) {
      throw new ServiceUnavailableException({ ok: false, ready: false, reason: 'worker' });
    }

    return { ok: true, ready: true };
  }
}
