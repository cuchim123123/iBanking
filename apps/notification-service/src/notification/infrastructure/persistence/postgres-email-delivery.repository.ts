import type { PoolClient } from 'pg';
import {
  EmailDelivery,
  type DeliveryKind,
  type DeliveryStatus,
} from '../../domain/entities/email-delivery.entity';
import type { EmailDeliveryRepositoryPort } from '../../application/ports/email-delivery.repository.port';

export class PostgresEmailDeliveryRepository implements EmailDeliveryRepositoryPort {
  constructor(private readonly client: PoolClient) {}

  async findByDedupeKey(dedupeKey: string): Promise<EmailDelivery | null> {
    // The lock also serializes creation when the delivery row does not exist yet.
    await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended('email:' || $1, 0))", [
      dedupeKey,
    ]);
    const result = await this.client.query<{
      dedupe_key: string;
      kind: DeliveryKind;
      payment_id: string;
      recipient_email: string;
      status: DeliveryStatus;
      attempts: number;
      last_error: string | null;
      updated_at: Date;
      job_attempt: number | null;
      lease_until: Date | null;
    }>(
      `SELECT dedupe_key, kind, payment_id, recipient_email, status, attempts, last_error, updated_at, job_attempt, lease_until
       FROM email_deliveries
       WHERE dedupe_key = $1
       FOR UPDATE`,
      [dedupeKey],
    );

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];
    return EmailDelivery.reconstitute({
      dedupeKey: row.dedupe_key,
      kind: row.kind,
      paymentId: row.payment_id,
      recipientEmail: row.recipient_email,
      status: row.status,
      attempts: row.attempts,
      lastError: row.last_error,
      updatedAt: row.updated_at,
      jobAttempt: row.job_attempt,
      leaseUntil: row.lease_until,
    });
  }

  async save(delivery: EmailDelivery): Promise<void> {
    await this.client.query(
      `INSERT INTO email_deliveries (
        dedupe_key, kind, payment_id, recipient_email, status, attempts, last_error, updated_at, job_attempt, lease_until
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (dedupe_key) DO UPDATE
      SET status = $5,
          attempts = $6,
          last_error = $7,
          updated_at = $8,
          job_attempt = $9,
          lease_until = $10
      WHERE email_deliveries.status NOT IN ('ACCEPTED_BY_SMTP', 'SKIPPED_EXPIRED', 'DLQ')`,
      [
        delivery.dedupeKey,
        delivery.kind,
        delivery.paymentId,
        delivery.recipientEmail,
        delivery.status,
        delivery.attempts,
        delivery.lastError,
        delivery.updatedAt,
        delivery.jobAttempt,
        delivery.leaseUntil,
      ],
    );
  }
}
