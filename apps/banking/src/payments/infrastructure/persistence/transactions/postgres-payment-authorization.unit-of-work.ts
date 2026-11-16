import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import {
  appendSettlementSignalOutbox,
  pgOutboxRunner,
} from '../../../../database/outbox-event.writer';
import type { VerifyOtpCommand } from '../../../application/commands/verify-otp/verify-otp.command';
import type {
  PaymentAuthorizationContext,
  PaymentAuthorizationUnitOfWork,
} from '../../../application/ports/transactions/payment-authorization.unit-of-work.port';
import { otpFingerprint } from '../../messaging/otp-fingerprint';
import { parseStoredAuthorization } from '../mappers/payment-persistence.mapper';
import { PostgresPaymentVerificationRepository } from '../repositories/postgres-payment-verification.repository';

@Injectable()
export class PostgresPaymentAuthorizationUnitOfWork implements PaymentAuthorizationUnitOfWork {
  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
  ) {}

  execute<T>(
    payerId: string,
    work: (context: PaymentAuthorizationContext) => Promise<T>,
  ): Promise<T> {
    const key = this.config.OTP_HMAC_KEY;
    const fingerprint = ({ data }: VerifyOtpCommand) =>
      otpFingerprint(key, 'verify', data.paymentId, data.otp);
    return this.db.transaction(async (client) => {
      await client.query('SELECT id FROM customers WHERE id = $1 FOR UPDATE', [payerId]);
      return work({
        payments: new PostgresPaymentVerificationRepository(client, key),
        findReplay: async (command) => {
          const {
            rows: [entry],
          } = await client.query<{ fingerprint: Buffer; response: unknown }>(
            "SELECT fingerprint, response FROM operations WHERE payer_id = $1 AND operation = 'VERIFY' AND key = $2",
            [payerId, command.data.key],
          );
          if (!entry) return null;
          return Buffer.from(entry.fingerprint).equals(fingerprint(command))
            ? parseStoredAuthorization(entry.response)
            : { error: 'IDEMPOTENCY_KEY_CONFLICT' };
        },
        saveResult: async (command, result) => {
          await client.query(
            "INSERT INTO operations (payer_id, operation, key, fingerprint, response) VALUES ($1, 'VERIFY', $2, $3, $4)",
            [payerId, command.data.key, fingerprint(command), result],
          );
        },
        now: async () => {
          const {
            rows: [{ now }],
          } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
          return now;
        },
        enqueueRevalidation: async (paymentId) => {
          await client.query(
            "INSERT INTO outbox (id, payment_id, operation, status) VALUES ($1, $2, 'REVALIDATE', 'PENDING')",
            [randomUUID(), paymentId],
          );
          await appendSettlementSignalOutbox(pgOutboxRunner(client), {
            signalType: 'banking.settlement.revalidate-requested.v1',
            paymentId,
            payerId,
          });
        },
      });
    });
  }
}
