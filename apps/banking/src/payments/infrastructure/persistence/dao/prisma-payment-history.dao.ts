import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client-banking';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  HistoryCursor,
  HistoryEntry,
  HistoryFilters,
  PaymentHistoryReadPort,
} from '../../../application/ports/dao/payment-history.dao.port';

@Injectable()
export class PrismaPaymentHistoryDao implements PaymentHistoryReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]> {
    const conditions: Prisma.Sql[] = [Prisma.sql`a.customer_id = ${payerId}::uuid`];

    if (filters?.status) {
      if (filters.status === 'PROCESSING') {
        conditions.push(Prisma.sql`p.status IN ('PROCESSING', 'AWAITING_UNIVERSITY')`);
      } else if (filters.status === 'SUCCEEDED') {
        conditions.push(Prisma.sql`p.status = 'SUCCEEDED' AND p.completed_at IS NOT NULL`);
      } else {
        conditions.push(Prisma.sql`p.status = ${filters.status}`);
      }
    } else {
      conditions.push(Prisma.sql`p.status = 'SUCCEEDED' AND p.completed_at IS NOT NULL`);
    }

    if (filters?.mssv) {
      conditions.push(Prisma.sql`p.mssv = ${filters.mssv.trim().toUpperCase()}`);
    }

    if (filters?.q?.trim()) {
      const like = `%${filters.q.trim()}%`;
      conditions.push(
        Prisma.sql`(p.id::text ILIKE ${like} OR p.obligation_id::text ILIKE ${like} OR COALESCE(p.mssv, '') ILIKE ${like})`,
      );
    }

    if (cursor) {
      conditions.push(
        Prisma.sql`(COALESCE(p.completed_at, p.created_at), p.id) < (${cursor.postedAt}::timestamptz, ${cursor.paymentId}::uuid)`,
      );
    }

    const whereClause = Prisma.join(conditions, ' AND ');

    return this.prisma.$queryRaw<HistoryEntry[]>`
      SELECT
        p.id::text AS "paymentId",
        p.obligation_id::text AS "invoiceId",
        p.amount_vnd::text AS "amountVnd",
        to_char(COALESCE(p.completed_at, p.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postedAt",
        p.mssv,
        CASE WHEN p.status = 'AWAITING_UNIVERSITY' THEN 'PROCESSING' ELSE p.status END AS "status",
        COALESCE(
          (
            SELECT CASE ed.status
              WHEN 'ACCEPTED_BY_SMTP' THEN 'ACCEPTED_BY_SMTP'
              WHEN 'UNKNOWN' THEN 'UNKNOWN'
              WHEN 'FAILED' THEN 'FAILED'
              WHEN 'DLQ' THEN 'FAILED'
              ELSE 'QUEUED'
            END
            FROM email_deliveries ed
            WHERE ed.dedupe_key = 'RECEIPT_EMAIL:' || p.id::text
            LIMIT 1
          ),
          'NOT_QUEUED'
        ) AS "receiptDeliveryStatus",
        'WRITE_DB_FALLBACK' AS "enrichmentSource"
      FROM payments p
      JOIN accounts a ON a.id = p.account_id
      WHERE ${whereClause}
      ORDER BY COALESCE(p.completed_at, p.created_at) DESC, p.id DESC
      LIMIT ${limit}
    `;
  }
}
