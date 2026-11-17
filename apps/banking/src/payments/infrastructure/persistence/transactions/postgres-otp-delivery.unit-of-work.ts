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
      // Lock payments BEFORE otp_outbox so OTP delivery never inverts lock order against VerifyOtp.
      const {
        rows: [paymentRow],
      } = await client.query<{
        recipient_email: string;
        payment_status: string;
      }>(
        `SELECT p.recipient_email, p.status AS payment_status
         FROM payments p
         WHERE p.id = $1
         FOR NO KEY UPDATE`,
        [paymentId],
      );

      const {
        rows: [row],
      } = paymentRow
        ? await client.query<{
            challenge_status: string;
            expires_at: Date;
            encrypted_otp: Buffer | null;
            db_now: Date;
          }>(
            `SELECT c.status AS challenge_status,
                    c.expires_at,
                    o.encrypted_otp,
                    clock_timestamp() AS db_now
             FROM otp_outbox o
             JOIN otp_challenges c ON c.payment_id = o.payment_id
             WHERE o.payment_id = $1
             ORDER BY c.created_at DESC
             LIMIT 1
             FOR NO KEY UPDATE OF o`,
            [paymentId],
          )
        : { rows: [] };

      if (
        !paymentRow ||
        !row ||
        !row.encrypted_otp ||
        paymentRow.payment_status !== 'PENDING_OTP' ||
        row.challenge_status !== 'ACTIVE' ||
        row.expires_at <= row.db_now
      ) {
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
        await client.query('UPDATE otp_outbox SET encrypted_otp = NULL WHERE payment_id = $1', [
          paymentId,
        ]);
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
        recipientEmail: paymentRow.recipient_email,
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
        await client.query(
          `INSERT INTO email_deliveries (
             dedupe_key, kind, payment_id, status, attempts, last_error, updated_at
           )
           VALUES ($1, 'OTP_EMAIL', $2::uuid, 'ACCEPTED_BY_SMTP', 1, NULL, clock_timestamp())
           ON CONFLICT (dedupe_key) DO UPDATE
           SET status = 'ACCEPTED_BY_SMTP',
               last_error = NULL,
               updated_at = clock_timestamp()
           WHERE email_deliveries.status NOT IN ('ACCEPTED_BY_SMTP', 'SKIPPED_EXPIRED', 'DLQ')`,
          [`OTP_EMAIL:${paymentId}`, paymentId],
        );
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
