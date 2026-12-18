import { PostgresOtpChallengeHeadRepository } from './postgres-otp-challenge-head.repository';
import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
import type {
  VerificationUnitOfWorkContext,
  VerificationUnitOfWorkPort,
} from '../../application/ports/verification-unit-of-work.port';
import { PostgresOtpOutboxAdapter } from './postgres-otp-outbox.adapter';
import { PostgresVerificationEvidenceRepository } from './postgres-verification-evidence.repository';

@Injectable()
export class PostgresVerificationUnitOfWork implements VerificationUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  execute<T>(
    paymentId: string,
    fn: (ctx: VerificationUnitOfWorkContext) => Promise<T>,
  ): Promise<T> {
    return runPoolTransaction(this.pool, async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('verification:otp:' || $1, 0))",
        [paymentId],
      );
      const {
        rows: [clock],
      } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      return fn({
        head: new PostgresOtpChallengeHeadRepository(client, paymentId),
        now: clock!.now,
        evidenceRepo: new PostgresVerificationEvidenceRepository(client),
        outbox: new PostgresOtpOutboxAdapter(client),
      });
    });
  }
}
