import type { Pool } from 'pg';
import type {
  PaymentInquiry,
  PaymentInquiryPort,
  PaymentTimelineInquiry,
} from '../../application/ports/payment-inquiry.port';

export class PostgresPaymentInquiryDao implements PaymentInquiryPort {
  constructor(private readonly pool: Pool) {}

  async findPayment(paymentId: string, payerId?: string): Promise<PaymentInquiry | null> {
    const { rows } = await this.pool.query<PaymentInquiry>(
      `SELECT id AS "paymentId", payer_id AS "payerId", account_id AS "accountId",
              obligation_id AS "obligationId", student_id AS "studentId",
              amount_vnd::text AS "amountVnd", status, failure_code AS "failureCode", version,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
              to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAt",
              to_char(otp_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "otpExpiresAt",
              terms_version AS "termsVersion", recipient_email AS "recipientEmail"
       FROM payments
       WHERE id = $1 AND ($2::uuid IS NULL OR payer_id = $2)`,
      [paymentId, payerId ?? null],
    );
    return rows[0] ?? null;
  }

  async findTimeline(paymentId: string, payerId?: string): Promise<PaymentTimelineInquiry | null> {
    const { rows } = await this.pool.query<PaymentTimelineInquiry>(
      `SELECT p.id AS "paymentId", p.status,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'stepName', step.step_name,
                  'status', step.status,
                  'executedAt', to_char(step.executed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                ) ORDER BY step.executed_at, step.step_name)
                FROM payment_saga_steps step WHERE step.saga_id = p.id
              ), '[]'::json) AS steps
       FROM payments p
       WHERE p.id = $1 AND ($2::uuid IS NULL OR p.payer_id = $2)`,
      [paymentId, payerId ?? null],
    );
    return rows[0] ?? null;
  }
}
