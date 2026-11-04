import { Injectable } from '@nestjs/common';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { HistoryCursor, HistoryEntry, PaymentHistoryReadPort } from '../application/queries/payment-history.handler';

@Injectable()
export class PaymentHistoryDao implements PaymentHistoryReadPort {
  constructor(private readonly db: Postgres) {}

  list(payerId: string, cursor: HistoryCursor | null, limit: number): Promise<HistoryEntry[]> {
    return this.db.read<HistoryEntry>(
      `SELECT p.id AS "paymentId", p.obligation_id AS "invoiceId", p.amount_vnd::text AS "amountVnd",
        to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postedAt"
       FROM payments p JOIN accounts a ON a.id = p.account_id
       WHERE a.customer_id = $1 AND p.status = 'SUCCEEDED'
       AND ($2::timestamptz IS NULL OR (p.completed_at, p.id) < ($2::timestamptz, $3::uuid))
       ORDER BY p.completed_at DESC, p.id DESC LIMIT $4`,
      [payerId, cursor?.postedAt ?? null, cursor?.paymentId ?? null, limit],
    );
  }
}
