import { Inject, Injectable } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import {
  appendOutboxEvent,
  nextAggregateVersion,
  pgOutboxRunner,
} from '../../../../database/outbox-event.writer';
import type {
  OtpDeliveryTarget,
  OtpDeliveryUnitOfWork,
} from '../../../application/ports/transactions/otp-delivery.unit-of-work.port';
import type { DeliveryStatus } from '../../../application/shared/payment.types';
import { openOtpEnvelope } from '../../messaging/otp-envelope';

@Injectable()
export class PostgresOtpDeliveryUnitOfWork implements OtpDeliveryUnitOfWork {
  constructor(
    private readonly db: Postgres,
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
  ) {}

  async claimDeliveryTarget(paymentId: string): Promise<OtpDeliveryTarget> {
    return this.db.transaction(async (client) => {
      const {
        rows: [row],
      } = await client.query<{
        recipient_email: string;
        payment_status: string;
        challenge_status: string;
        expires_at: Date;
        encrypted_otp: Buffer | null;
        db_now: Date;
      }>(
        `SELECT p.recipient_email, p.status AS payment_status, c.status AS challenge_status,
         c.expires_at, o.encrypted_otp, clock_timestamp() AS db_now
         FROM otp_outbox o
         JOIN payments p ON p.id = o.payment_id
         JOIN otp_challenges c ON c.payment_id = o.payment_id
         WHERE o.payment_id = $1
         ORDER BY c.created_at DESC
         LIMIT 1
         FOR UPDATE OF o`,
        [paymentId],
      );

      if (
        !row ||
        !row.encrypted_otp ||
        row.payment_status !== 'PENDING_OTP' ||
        row.challenge_status !== 'ACTIVE' ||
        row.expires_at <= row.db_now
      ) {
        await client.query('UPDATE otp_outbox SET encrypted_otp = NULL WHERE payment_id = $1', [
          paymentId,
        ]);
        const {
          rows: [skipped],
        } = await client.query<{ payerId: string | null }>(
          `UPDATE payments p
           SET otp_delivery_status = 'FAILED'
           FROM accounts a
           WHERE p.id = $1
             AND p.account_id = a.id
             AND p.otp_delivery_status = 'REQUESTED'
           RETURNING a.customer_id::text AS "payerId"`,
          [paymentId],
        );
        const payerId = skipped?.payerId;
        if (payerId) {
          const runner = pgOutboxRunner(client);
          const deliveryVersion = await nextAggregateVersion(
            runner,
            'EmailJob',
            paymentId,
            'banking.email.delivery-recorded.v1',
          );
          await appendOutboxEvent(runner, {
            eventType: 'banking.email.delivery-recorded.v1',
            aggregateType: 'EmailJob',
            aggregateId: paymentId,
            aggregateVersion: deliveryVersion,
            payerId,
            buildPayload: (occurredAtUs) => ({
              kind: 'OTP_EMAIL',
              paymentId,
              payerId,
              deliveryVersion,
              status: 'FAILED',
              recordedAt: occurredAtUs,
              errorReason: 'INACTIVE_OR_EXPIRED',
            }),
          });
        }
        return { kind: 'skip', reason: 'INACTIVE_OR_EXPIRED' };
      }

      return {
        kind: 'ready',
        recipientEmail: row.recipient_email,
        otp: openOtpEnvelope(this.config.OTP_HMAC_KEY, paymentId, row.encrypted_otp),
      };
    });
  }

  async recordDeliveryOutcome(paymentId: string, status: DeliveryStatus): Promise<void> {
    await this.db.transaction(async (client) => {
      const {
        rows: [updated],
      } = await client.query<{ payerId: string | null }>(
        `UPDATE payments p
         SET otp_delivery_status = $2
         FROM accounts a
         WHERE p.id = $1
           AND p.account_id = a.id
           AND p.otp_delivery_status IN ('REQUESTED', 'FAILED', 'UNKNOWN')
         RETURNING a.customer_id::text AS "payerId"`,
        [paymentId, status],
      );
      if (status === 'ACCEPTED_BY_SMTP') {
        await client.query('UPDATE otp_outbox SET encrypted_otp = NULL WHERE payment_id = $1', [
          paymentId,
        ]);
      }
      const payerId = updated?.payerId;
      if (payerId && status !== 'REQUESTED') {
        const runner = pgOutboxRunner(client);
        const deliveryVersion = await nextAggregateVersion(
          runner,
          'EmailJob',
          paymentId,
          'banking.email.delivery-recorded.v1',
        );
        await appendOutboxEvent(runner, {
          eventType: 'banking.email.delivery-recorded.v1',
          aggregateType: 'EmailJob',
          aggregateId: paymentId,
          aggregateVersion: deliveryVersion,
          payerId,
          buildPayload: (occurredAtUs) => ({
            kind: 'OTP_EMAIL',
            paymentId,
            payerId,
            deliveryVersion,
            status,
            recordedAt: occurredAtUs,
          }),
        });
      }
    });
  }
}
