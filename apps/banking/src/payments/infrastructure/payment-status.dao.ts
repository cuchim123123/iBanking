import { Injectable } from '@nestjs/common';
import { Postgres } from '../../../../../packages/runtime/postgres';

import type { PaymentStatusReadPort } from '../application/ports/payment-status-read.port';

@Injectable()
export class PaymentStatusDao implements PaymentStatusReadPort {
  constructor(private readonly db: Postgres) {}

  async find(payerId: string, paymentId: string) {
    const [row] = await this.db.read<{
      paymentId: string; invoiceId: string; amountVnd: string; status: string; createdAt: Date;
      completedAt: Date | null; failureCode: string | null; deliveryStatus: string; otpExpiresAt: Date;
    }>(
      `SELECT p.id AS "paymentId", p.obligation_id AS "invoiceId", p.amount_vnd::text AS "amountVnd",
        CASE WHEN p.status = 'PENDING_OTP' AND o.expires_at <= clock_timestamp() THEN 'EXPIRED'
             WHEN p.status = 'AWAITING_UNIVERSITY' THEN 'PROCESSING' ELSE p.status END AS status,
        p.created_at AS "createdAt", p.completed_at AS "completedAt", p.failure_code AS "failureCode",
        p.otp_delivery_status AS "deliveryStatus", o.expires_at AS "otpExpiresAt"
        FROM payments p JOIN accounts a ON a.id = p.account_id
        JOIN otp_challenges o ON o.payment_id = p.id WHERE p.id = $1 AND a.customer_id = $2`,
      [paymentId, payerId],
    );
    if (!row) return null;
    const { completedAt, failureCode, ...status } = row;
    return { ...status, ...(completedAt && { completedAt }), ...(failureCode && { failureCode }) };
  }
}
