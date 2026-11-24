import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction, runWithDeadlockRetry } from '@ibanking/runtime';
import type {
  VerificationUnitOfWorkContext,
  VerificationUnitOfWorkPort,
} from '../../application/ports/verification-unit-of-work.port';
import { PostgresOtpChallengeRepository } from './postgres-otp-challenge.repository';
import { PostgresOtpDeliveryPayloadAdapter } from './postgres-otp-delivery-payload.adapter';
import { PostgresOtpOutboxAdapter } from './postgres-otp-outbox.adapter';

@Injectable()
export class PostgresVerificationUnitOfWork implements VerificationUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async execute<T>(fn: (ctx: VerificationUnitOfWorkContext) => Promise<T>): Promise<T> {
    return runWithDeadlockRetry(() =>
      runPoolTransaction(this.pool, async (client) => {
        const otpRepo = new PostgresOtpChallengeRepository(client);
        const outbox = new PostgresOtpOutboxAdapter(client);
        const payloads = new PostgresOtpDeliveryPayloadAdapter(client);
        const withSavepoint = async <R>(work: () => Promise<R>): Promise<R> => {
          await client.query('SAVEPOINT otp_attempt');
          try {
            const result = await work();
            await client.query('RELEASE SAVEPOINT otp_attempt');
            return result;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT otp_attempt').catch(() => {});
            throw err;
          }
        };
        return fn({ otpRepo, outbox, payloads, withSavepoint });
      }),
    );
  }
}
