import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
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
    return runPoolTransaction(this.pool, async (client) => {
      const otpRepo = new PostgresOtpChallengeRepository(client);
      const outbox = new PostgresOtpOutboxAdapter(client);
      const payloads = new PostgresOtpDeliveryPayloadAdapter(client);
      return fn({ otpRepo, outbox, payloads });
    });
  }
}
