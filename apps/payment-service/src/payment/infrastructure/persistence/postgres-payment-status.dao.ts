import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type {
  PaymentStatusReadPort,
  PaymentStatusView,
} from '../../application/ports/payment.ports';

interface PaymentStatusRow {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  status: string;
  deliveryStatus?: string;
  createdAt: string;
  otpExpiresAt?: string | null;
  completedAt: string | null;
  failureCode: string | null;
}

@Injectable()
export class PostgresPaymentStatusDao implements PaymentStatusReadPort {
  constructor(private readonly pool: Pool) {}

  async findStatus(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    const res = await this.pool.query<PaymentStatusRow>(
      `SELECT id::text AS "paymentId",
              obligation_id::text AS "invoiceId",
              amount_vnd::text AS "amountVnd",
              status,
              CASE WHEN status = 'PENDING_OTP' THEN 'REQUESTED' ELSE 'ACCEPTED_BY_SMTP' END AS "deliveryStatus",
              failure_code AS "failureCode",
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
              to_char(otp_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "otpExpiresAt",
              to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAt"
       FROM payments
       WHERE id = $1 AND payer_id = $2`,
      [paymentId, payerId],
    );

    if (res.rows.length === 0) return null;
    return res.rows[0]!;
  }
}
