import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction, runWithDeadlockRetry } from '@ibanking/runtime';
import type {
  VerificationUnitOfWorkContext,
  VerificationUnitOfWorkPort,
} from '../../application/ports/verification-unit-of-work.port';
import { PostgresOtpOutboxAdapter } from './postgres-otp-outbox.adapter';
import { PostgresVerificationEvidenceRepository } from './postgres-verification-evidence.repository';

@Injectable()
export class PostgresVerificationUnitOfWork implements VerificationUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async execute<T>(fn: (ctx: VerificationUnitOfWorkContext) => Promise<T>): Promise<T> {
    return runWithDeadlockRetry(() =>
      runPoolTransaction(this.pool, async (client) => {
        const evidenceRepo = new PostgresVerificationEvidenceRepository(client);
        const outbox = new PostgresOtpOutboxAdapter(client);
        return fn({ evidenceRepo, outbox });
      }),
    );
  }
}
