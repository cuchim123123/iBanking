import { Injectable } from '@nestjs/common';
import { Postgres } from '@ibanking/runtime/postgres';
import {
  appendOutboxEvent,
  nextAggregateVersion,
  pgOutboxRunner,
  type OutboxSqlRunner,
} from '../../../../database/outbox-event.writer';
import type {
  EmailDeliveryTrackingPort,
  EmailJobKind,
} from '../../../application/ports/external/email-delivery-tracking.port';

function dedupeKeyFor(kind: EmailJobKind, paymentId: string): string {
  return `${kind}:${paymentId}`;
}

async function upsertEmailDelivery(
  runner: OutboxSqlRunner,
  params: {
    kind: EmailJobKind;
    paymentId: string;
    status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'SKIPPED_EXPIRED' | 'DLQ';
    attempts: number;
    lastError?: string;
  },
): Promise<void> {
  await runner.execute(
    `INSERT INTO email_deliveries (
       dedupe_key, kind, payment_id, status, attempts, last_error, updated_at
     )
     VALUES ($1, $2, $3::uuid, $4, $5, $6, clock_timestamp())
     ON CONFLICT (dedupe_key) DO UPDATE
     SET status = EXCLUDED.status,
         attempts = GREATEST(email_deliveries.attempts, EXCLUDED.attempts),
         last_error = EXCLUDED.last_error,
         updated_at = clock_timestamp()
     WHERE email_deliveries.status NOT IN ('ACCEPTED_BY_SMTP', 'SKIPPED_EXPIRED', 'DLQ')`,
    [
      dedupeKeyFor(params.kind, params.paymentId),
      params.kind,
      params.paymentId,
      params.status,
      params.attempts,
      params.lastError ?? null,
    ],
  );
}

/**
 * PostgreSQL adapter for durable notification idempotency (`email_deliveries`),
 * OTP outbox status alignment, and transactional Kafka delivery outcome emission.
 */
@Injectable()
export class PostgresEmailDeliveryTrackingRepository implements EmailDeliveryTrackingPort {
  constructor(private readonly db: Postgres) {}

  async isTerminallyHandled(kind: EmailJobKind, paymentId: string): Promise<boolean> {
    const [row] = await this.db.read<{ status: string }>(
      `SELECT status
       FROM email_deliveries
       WHERE dedupe_key = $1
         AND status IN ('ACCEPTED_BY_SMTP', 'SKIPPED_EXPIRED', 'DLQ')`,
      [dedupeKeyFor(kind, paymentId)],
    );
    return Boolean(row);
  }

  async recordOtpAttemptFailure(params: {
    paymentId: string;
    attempt: number;
    status: 'FAILED' | 'UNKNOWN';
    lastError: string;
  }): Promise<void> {
    await this.db.transaction(async (client) => {
      const runner = pgOutboxRunner(client);
      await upsertEmailDelivery(runner, {
        kind: 'OTP_EMAIL',
        paymentId: params.paymentId,
        status: params.status,
        attempts: params.attempt,
        lastError: params.lastError,
      });
      await client.query(
        'UPDATE otp_outbox SET attempts = GREATEST(attempts, $2) WHERE payment_id = $1',
        [params.paymentId, params.attempt],
      );
    });
  }

  async recordOtpExhaustedDlq(params: {
    paymentId: string;
    attempt: number;
    lastError: string;
  }): Promise<void> {
    await this.db.transaction(async (client) => {
      const runner = pgOutboxRunner(client);
      // Canonical lock order: payments -> otp_outbox -> email_deliveries -> payer_watermarks.
      const {
        rows: [updated],
      } = await client.query<{ payerId: string | null }>(
        `UPDATE payments p
         SET otp_delivery_status = 'FAILED'
         FROM accounts a
         WHERE p.id = $1
           AND p.account_id = a.id
           AND p.otp_delivery_status <> 'ACCEPTED_BY_SMTP'
         RETURNING a.customer_id::text AS "payerId"`,
        [params.paymentId],
      );
      await client.query(
        `UPDATE otp_outbox
         SET status = 'STALLED',
             encrypted_otp = NULL,
             attempts = GREATEST(attempts, $2),
             lease_until = NULL,
             claim_token = NULL
         WHERE payment_id = $1
           AND status <> 'DONE'`,
        [params.paymentId, params.attempt],
      );
      await upsertEmailDelivery(runner, {
        kind: 'OTP_EMAIL',
        paymentId: params.paymentId,
        status: 'DLQ',
        attempts: params.attempt,
        lastError: params.lastError,
      });
      const payerId = updated?.payerId;
      if (payerId) {
        const deliveryVersion = await nextAggregateVersion(
          runner,
          'EmailJob',
          params.paymentId,
          'banking.email.delivery-recorded.v1',
        );
        await appendOutboxEvent(runner, {
          eventType: 'banking.email.delivery-recorded.v1',
          aggregateType: 'EmailJob',
          aggregateId: params.paymentId,
          aggregateVersion: deliveryVersion,
          payerId,
          buildPayload: (occurredAtUs) => ({
            kind: 'OTP_EMAIL',
            paymentId: params.paymentId,
            payerId,
            deliveryVersion,
            status: 'FAILED',
            recordedAt: occurredAtUs,
            errorReason: params.lastError,
          }),
        });
      }
    });
  }

  async recordOtpCompleted(params: {
    paymentId: string;
    attempt: number;
    status: 'ACCEPTED_BY_SMTP' | 'SKIPPED_EXPIRED';
    lastError?: string;
  }): Promise<void> {
    await this.db.transaction(async (client) => {
      const runner = pgOutboxRunner(client);
      const outboxStatus = params.status === 'ACCEPTED_BY_SMTP' ? 'DONE' : 'STALLED';
      await client.query(
        `UPDATE otp_outbox
         SET status = $2,
             encrypted_otp = NULL,
             attempts = GREATEST(attempts, $3),
             lease_until = NULL,
             claim_token = NULL
         WHERE payment_id = $1
           AND status <> 'DONE'`,
        [params.paymentId, outboxStatus, params.attempt],
      );
      await upsertEmailDelivery(runner, {
        kind: 'OTP_EMAIL',
        paymentId: params.paymentId,
        status: params.status,
        attempts: params.attempt,
        lastError: params.lastError,
      });
    });
  }

  async recordReceiptOutcome(params: {
    paymentId: string;
    payerId: string;
    attempt: number;
    status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'DLQ';
    lastError?: string;
    emitDeliveryEvent: boolean;
  }): Promise<void> {
    await this.db.transaction(async (client) => {
      const runner = pgOutboxRunner(client);
      if (params.status === 'ACCEPTED_BY_SMTP') {
        await client.query(
          `UPDATE outbox
           SET status = 'DONE',
               attempts = GREATEST(attempts, $2),
               lease_until = NULL,
               claim_token = NULL
           WHERE payment_id = $1
             AND operation = 'RECEIPT'`,
          [params.paymentId, params.attempt],
        );
      } else if (params.status === 'DLQ') {
        await client.query(
          `UPDATE outbox
           SET status = 'STALLED',
               attempts = GREATEST(attempts, $2),
               lease_until = NULL,
               claim_token = NULL
           WHERE payment_id = $1
             AND operation = 'RECEIPT'
             AND status <> 'DONE'`,
          [params.paymentId, params.attempt],
        );
      } else {
        await client.query(
          `UPDATE outbox
           SET attempts = GREATEST(attempts, $2)
           WHERE payment_id = $1
             AND operation = 'RECEIPT'
             AND status <> 'DONE'`,
          [params.paymentId, params.attempt],
        );
      }
      await upsertEmailDelivery(runner, {
        kind: 'RECEIPT_EMAIL',
        paymentId: params.paymentId,
        status: params.status,
        attempts: params.attempt,
        lastError: params.lastError,
      });
      if (!params.emitDeliveryEvent) return;

      const deliveryVersion = await nextAggregateVersion(
        runner,
        'EmailJob',
        params.paymentId,
        'banking.email.delivery-recorded.v1',
      );
      const eventStatus = params.status === 'DLQ' ? 'FAILED' : params.status;
      await appendOutboxEvent(runner, {
        eventType: 'banking.email.delivery-recorded.v1',
        aggregateType: 'EmailJob',
        aggregateId: params.paymentId,
        aggregateVersion: deliveryVersion,
        payerId: params.payerId,
        buildPayload: (occurredAtUs) => ({
          kind: 'RECEIPT_EMAIL',
          paymentId: params.paymentId,
          payerId: params.payerId,
          deliveryVersion,
          status: eventStatus,
          recordedAt: occurredAtUs,
          ...(params.lastError ? { errorReason: params.lastError } : {}),
        }),
      });
    });
  }
}
