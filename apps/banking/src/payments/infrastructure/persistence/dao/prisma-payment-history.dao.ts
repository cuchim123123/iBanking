import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  HistoryCursor,
  HistoryEntry,
  PaymentHistoryReadPort,
} from '../../../application/ports/dao/payment-history.dao.port';

@Injectable()
export class PrismaPaymentHistoryDao implements PaymentHistoryReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
  ): Promise<HistoryEntry[]> {
    if (cursor) {
      return this.prisma.$queryRaw<HistoryEntry[]>`
        SELECT
          p.id::text AS "paymentId",
          p.obligation_id::text AS "invoiceId",
          p.amount_vnd::text AS "amountVnd",
          to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postedAt"
        FROM payments p
        JOIN accounts a ON a.id = p.account_id
        WHERE a.customer_id = ${payerId}::uuid
          AND p.status = 'SUCCEEDED'
          AND p.completed_at IS NOT NULL
          AND (p.completed_at, p.id) < (${cursor.postedAt}::timestamptz, ${cursor.paymentId}::uuid)
        ORDER BY p.completed_at DESC, p.id DESC
        LIMIT ${limit}
      `;
    }

    return this.prisma.$queryRaw<HistoryEntry[]>`
      SELECT
        p.id::text AS "paymentId",
        p.obligation_id::text AS "invoiceId",
        p.amount_vnd::text AS "amountVnd",
        to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postedAt"
      FROM payments p
      JOIN accounts a ON a.id = p.account_id
      WHERE a.customer_id = ${payerId}::uuid
        AND p.status = 'SUCCEEDED'
        AND p.completed_at IS NOT NULL
      ORDER BY p.completed_at DESC, p.id DESC
      LIMIT ${limit}
    `;
  }
}
