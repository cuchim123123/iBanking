import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  ReconciliationAuditPort,
  ReconciliationSummary,
} from '../../../application/ports/repositories/reconciliation-audit.repository.port';

@Injectable()
export class PrismaReconciliationAuditRepository implements ReconciliationAuditPort {
  constructor(private readonly prisma: PrismaService) {}

  async status() {
    const [overdue, quarantine] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          paymentId: string;
          acceptUntil: Date;
          workId: string | null;
          workStatus: string | null;
        }>
      >`
        SELECT
          p.id::text AS "paymentId",
          p.accept_until AS "acceptUntil",
          w.id::text AS "workId",
          w.status AS "workStatus"
        FROM payments p
        LEFT JOIN outbox w ON w.payment_id = p.id AND w.operation = 'RESOLVE'
        WHERE p.status = 'AWAITING_UNIVERSITY'
          AND p.accept_until <= clock_timestamp()
        ORDER BY p.accept_until ASC, p.id ASC
        LIMIT 100
      `,
      this.prisma.settlementQuarantine.findMany({
        orderBy: [{ recordedAt: 'desc' }, { digest: 'asc' }],
        take: 100,
        select: {
          paymentId: true,
          source: true,
          reason: true,
          recordedAt: true,
        },
      }),
    ]);

    return { overdue, quarantine };
  }

  async record(actor: string, inputCursor: string | null, summary: ReconciliationSummary) {
    await this.prisma.reconciliationPage.create({
      data: {
        id: randomUUID(),
        actor,
        inputCursor,
        nextCursor: summary.nextCursor,
        matched: summary.matched,
        quarantined: summary.quarantined,
      },
    });
  }
}
