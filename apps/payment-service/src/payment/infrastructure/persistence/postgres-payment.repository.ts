import type { Pool, PoolClient } from 'pg';
import { OptimisticConcurrencyError, Payment, type PaymentStatus } from '../../domain';
import type { PaymentRepositoryPort } from '../../application/ports/payment.ports';

interface PaymentRow {
  id: string;
  payer_id: string;
  account_id: string;
  obligation_id: string;
  obligation_version: string;
  student_id: string | null;
  amount_vnd: string;
  terms_version: string;
  recipient_email: string;
  status: PaymentStatus;
  failure_code: string | null;
  version: number;
  accept_until: Date | null;
  request_envelope: unknown;
  request_fingerprint: string | null;
  outcome_evidence: unknown;
  created_at: Date;
  completed_at: Date | null;
}

export class PostgresPaymentRepository implements PaymentRepositoryPort {
  constructor(private readonly pool: Pool) {}

  private mapRow(row: PaymentRow): Payment {
    return Payment.reconstitute({
      id: row.id,
      payerId: row.payer_id,
      accountId: row.account_id,
      obligationId: row.obligation_id,
      obligationVersion: row.obligation_version,
      studentId: row.student_id,
      amountVnd: row.amount_vnd,
      termsVersion: row.terms_version,
      recipientEmail: row.recipient_email,
      status: row.status,
      failureCode: row.failure_code,
      version: row.version,
      acceptUntil: row.accept_until,
      requestEnvelope: row.request_envelope,
      requestFingerprint: row.request_fingerprint,
      outcomeEvidence: row.outcome_evidence,
      createdAt: row.created_at,
      completedAt: row.completed_at,
    });
  }

  async findById(id: string, client?: PoolClient): Promise<Payment | null> {
    const db = client ?? this.pool;
    const res = await db.query<PaymentRow>(
      `SELECT id, payer_id, account_id, obligation_id, obligation_version,
              student_id, amount_vnd::text, terms_version, recipient_email,
              status, failure_code, version, accept_until,
              request_envelope, request_fingerprint, outcome_evidence,
              created_at, completed_at
       FROM payments WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]!);
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<Payment | null> {
    const res = await client.query<PaymentRow>(
      `SELECT id, payer_id, account_id, obligation_id, obligation_version,
              student_id, amount_vnd::text, terms_version, recipient_email,
              status, failure_code, version, accept_until,
              request_envelope, request_fingerprint, outcome_evidence,
              created_at, completed_at
       FROM payments WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]!);
  }

  async save(payment: Payment, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO payments (
         id, payer_id, account_id, obligation_id, obligation_version,
         student_id, amount_vnd, terms_version, recipient_email,
         status, failure_code, version, accept_until,
         request_envelope, request_fingerprint, outcome_evidence
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        payment.id,
        payment.payerId,
        payment.accountId,
        payment.obligationId,
        payment.obligationVersion,
        payment.studentId,
        payment.amountVnd.toString(),
        payment.termsVersion,
        payment.recipientEmail,
        payment.status,
        payment.failureCode,
        payment.version,
        payment.acceptUntil,
        payment.requestEnvelope ? JSON.stringify(payment.requestEnvelope) : null,
        payment.requestFingerprint,
        payment.outcomeEvidence ? JSON.stringify(payment.outcomeEvidence) : null,
      ],
    );
    payment.commitVersion();
  }

  async update(payment: Payment, client: PoolClient): Promise<void> {
    const res = await client.query(
      `UPDATE payments
       SET status = $2, failure_code = $3, version = $4,
           accept_until = $5, request_envelope = $6,
           request_fingerprint = $7, outcome_evidence = $8,
           completed_at = CASE WHEN $2 IN ('SUCCEEDED', 'FAILED', 'EXPIRED') THEN clock_timestamp() ELSE completed_at END
       WHERE id = $1
         AND version = $9`,
      [
        payment.id,
        payment.status,
        payment.failureCode,
        payment.version,
        payment.acceptUntil,
        payment.requestEnvelope ? JSON.stringify(payment.requestEnvelope) : null,
        payment.requestFingerprint,
        payment.outcomeEvidence ? JSON.stringify(payment.outcomeEvidence) : null,
        payment.persistedVersion,
      ],
    );

    if ((res.rowCount ?? 0) === 0) {
      throw new OptimisticConcurrencyError(
        `Stale payment update rejected for payment ${payment.id}: expected version ${payment.persistedVersion}`,
      );
    }

    payment.commitVersion();
  }

  async countRecentIssuances(
    payerId: string,
    windowSeconds: number,
    client?: PoolClient,
  ): Promise<number> {
    const db = client ?? this.pool;
    const res = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM payments
       WHERE payer_id = $1
         AND created_at >= clock_timestamp() - ($2 || ' seconds')::interval`,
      [payerId, windowSeconds],
    );
    return res.rows[0]?.count ?? 0;
  }
}
