import type { Pool } from 'pg';
import type {
  ListPaymentHistory,
  PaymentHistoryPage,
  PaymentHistoryPort,
} from '../../application/ports/payment-history.port';

export class PostgresPaymentHistoryDao implements PaymentHistoryPort {
  constructor(private readonly pool: Pool) {}

  async list(query: ListPaymentHistory): Promise<PaymentHistoryPage> {
    const statuses =
      query.status === 'PROCESSING'
        ? ['PROCESSING', 'AWAITING_UNIVERSITY']
        : [query.status ?? 'SUCCEEDED'];
    const { rows } = await this.pool.query<PaymentHistoryPage>(
      `WITH page AS (
         SELECT id AS "paymentId", obligation_id AS "obligationId", student_id AS "studentId",
                beneficiary_name AS "beneficiaryName",
                amount_vnd::text AS "amountVnd", status,
                to_char(COALESCE(completed_at, created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sortAt",
                to_char(otp_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "otpExpiresAt"
         FROM payments
         WHERE payer_id = $1
           AND status = ANY($2::text[])
           AND ($3::text IS NULL OR student_id = $3)
           AND ($4::timestamptz IS NULL OR (COALESCE(completed_at, created_at), id) < (
             COALESCE((SELECT COALESCE(anchor.completed_at, anchor.created_at)
                       FROM payments anchor WHERE anchor.id = $5 AND anchor.payer_id = $1), $4),
             $5::uuid
           ))
           AND (status <> 'SUCCEEDED' OR completed_at IS NOT NULL)
           AND ($7::text IS NULL
                OR strpos(id::text, lower($7)) > 0
                OR strpos(obligation_id::text, lower($7)) > 0
                OR strpos(lower(student_id), lower($7)) > 0
                OR strpos(lower(beneficiary_name), lower($7)) > 0)
         ORDER BY COALESCE(completed_at, created_at) DESC, id DESC
         LIMIT $6
       )
       SELECT COALESCE(json_agg(page ORDER BY "sortAt" DESC, "paymentId" DESC), '[]'::json) AS rows,
              COALESCE((SELECT last_seq::text FROM payer_watermarks WHERE payer_id = $1), '0') AS "lastSeq"
       FROM page`,
      [
        query.payerId,
        statuses,
        query.studentId ?? null,
        query.before?.sortAt ?? null,
        query.before?.paymentId ?? null,
        query.limit,
        query.search ?? null,
      ],
    );
    return rows[0]!;
  }

  async findPayerWatermark(payerId: string): Promise<string> {
    const { rows } = await this.pool.query<{ lastSeq: string }>(
      'SELECT last_seq::text AS "lastSeq" FROM payer_watermarks WHERE payer_id = $1',
      [payerId],
    );
    return rows[0]?.lastSeq ?? '0';
  }
}
