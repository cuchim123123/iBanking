import { Inject, Injectable } from '@nestjs/common';
import { PAYMENT_UNIT_OF_WORK_PORT, type PaymentUnitOfWorkPort } from '../ports/payment.ports';

export interface PaymentStatusView {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  failureCode?: string | null;
}

interface PaymentStatusRow {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
  failureCode: string | null;
}

@Injectable()
export class PaymentStatusHandler {
  constructor(
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
  ) {}

  async execute(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    const rows = await this.uow.read<PaymentStatusRow>(
      `SELECT id::text AS "paymentId",
              obligation_id::text AS "invoiceId",
              amount_vnd::text AS "amountVnd",
              status,
              failure_code AS "failureCode",
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
              to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAt"
       FROM payments
       WHERE id = $1 AND payer_id = $2`,
      [paymentId, payerId],
    );

    if (rows.length === 0) return null;
    return rows[0];
  }
}
