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
  beneficiary_name: string | null;
  amount_vnd: string;
  terms_version: string;
  recipient_email: string;
  status: PaymentStatus;
  failure_code: string | null;
  version: number;
  accept_until: Date | null;
  otp_expires_at: Date | null;
  otp_generation: number | null;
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
      beneficiaryName: row.beneficiary_name,
      amountVnd: row.amount_vnd,
      termsVersion: row.terms_version,
      recipientEmail: row.recipient_email,
      status: row.status,
      failureCode: row.failure_code,
      version: row.version,
      acceptUntil: row.accept_until,
      otpExpiresAt: row.otp_expires_at,
      otpGeneration: row.otp_generation,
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
              student_id, beneficiary_name, amount_vnd::text, terms_version, recipient_email,
              status, failure_code, version, accept_until, otp_expires_at, otp_generation,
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
              student_id, beneficiary_name, amount_vnd::text, terms_version, recipient_email,
              status, failure_code, version, accept_until, otp_expires_at, otp_generation,
              request_envelope, request_fingerprint, outcome_evidence,
              created_at, completed_at
       FROM payments WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]!);
  }

  async findLatestStatusForObligation(
    obligationId: string,
    payerId: string,
    client?: PoolClient,
  ): Promise<PaymentStatus | null> {
    const db = client ?? this.pool;
    const res = await db.query<{ status: PaymentStatus }>(
      `SELECT CASE
                WHEN status = 'PENDING_OTP' AND otp_expires_at IS NOT NULL AND otp_expires_at <= clock_timestamp()
                  THEN 'EXPIRED'
                ELSE status
              END AS status
       FROM payments
       WHERE obligation_id = $1 AND payer_id = $2
       ORDER BY CASE
                  WHEN status = 'SUCCEEDED' THEN 0
                  WHEN status IN ('PROCESSING', 'AWAITING_UNIVERSITY') THEN 1
                  WHEN status = 'PENDING_OTP' THEN 2
                  ELSE 3
                END,
                created_at DESC
       LIMIT 1`,
      [obligationId.toLowerCase(), payerId.toLowerCase()],
    );
    if (res.rows.length === 0) return null;
    return res.rows[0]!.status;
  }

  async save(payment: Payment, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO payments (
         id, payer_id, account_id, obligation_id, obligation_version,
         student_id, amount_vnd, terms_version, recipient_email,
         status, failure_code, version, accept_until, otp_expires_at, otp_generation,
         request_envelope, request_fingerprint, outcome_evidence, beneficiary_name,created_at,completed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,$21)`,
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
        payment.otpExpiresAt,
        payment.otpGeneration,
        payment.requestEnvelope ? JSON.stringify(payment.requestEnvelope) : null,
        payment.requestFingerprint,
        payment.outcomeEvidence ? JSON.stringify(payment.outcomeEvidence) : null,
        payment.beneficiaryName,
        payment.createdAt,
        payment.completedAt,
      ],
    );
    payment.commitVersion();
  }

  async update(payment: Payment, client: PoolClient): Promise<void> {
    const res = await client.query(
      `UPDATE payments
       SET status = $2, failure_code = $3, version = $4,
           accept_until = $5, otp_expires_at = $6, otp_generation = $11, request_envelope = $7,
           request_fingerprint = $8, outcome_evidence = $9,
           completed_at = $12
       WHERE id = $1
         AND version = $10`,
      [
        payment.id,
        payment.status,
        payment.failureCode,
        payment.version,
        payment.acceptUntil,
        payment.otpExpiresAt,
        payment.requestEnvelope ? JSON.stringify(payment.requestEnvelope) : null,
        payment.requestFingerprint,
        payment.outcomeEvidence ? JSON.stringify(payment.outcomeEvidence) : null,
        payment.persistedVersion,
        payment.otpGeneration,
        payment.completedAt,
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
    const timestamps = await this.listRecentIssuanceTimestamps(payerId, windowSeconds, client);
    return timestamps.length;
  }

  async recordOtpIssuance(
    input: { id: string; paymentId: string; payerId: string; generation: number },
    client: PoolClient,
  ): Promise<void> {
    await client.query(
      `INSERT INTO otp_issuances (id, payment_id, payer_id, generation, created_at)
       VALUES ($1, $2, $3, $4, clock_timestamp())
       ON CONFLICT (id) DO NOTHING`,
      [input.id, input.paymentId.toLowerCase(), input.payerId.toLowerCase(), input.generation],
    );
  }

  async listRecentIssuanceTimestamps(
    payerId: string,
    windowSeconds: number,
    client?: PoolClient,
  ): Promise<Array<{ id: string; createdAtMs: number }>> {
    const db = client ?? this.pool;
    const normalizedPayerId = payerId.toLowerCase();
    const res = await db.query<{ id: string; created_at_ms: string }>(
      `SELECT id::text AS id,
              ROUND(EXTRACT(EPOCH FROM created_at) * 1000)::bigint::text AS created_at_ms
       FROM otp_issuances
       WHERE payer_id = $1
         AND created_at >= clock_timestamp() - ($2 || ' seconds')::interval
       UNION ALL
       SELECT p.id::text AS id,
              ROUND(EXTRACT(EPOCH FROM p.created_at) * 1000)::bigint::text AS created_at_ms
       FROM payments p
       WHERE p.payer_id = $1
         AND p.created_at >= clock_timestamp() - ($2 || ' seconds')::interval
         AND NOT EXISTS (
           SELECT 1 FROM otp_issuances i WHERE i.payment_id = p.id
         )`,
      [normalizedPayerId, windowSeconds],
    );
    return res.rows.map((r) => ({
      id: r.id,
      createdAtMs: Number(r.created_at_ms),
    }));
  }
}
