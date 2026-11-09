import { randomUUID } from 'node:crypto';
import type { Postgres } from '@ibanking/runtime/postgres';
import type { PrismaService } from '../../database/prisma.service';
import type {
  ReconciliationAuditPort,
  ReconciliationSummary,
} from '../application/commands/reconcile-terminals/reconcile-terminals.handler';

export class ReconciliationAdapter implements ReconciliationAuditPort {
  constructor(
    private readonly db: Postgres,
    private readonly prisma?: PrismaService,
  ) {}

  async status() {
    if (this.prisma) {
      const [overdueRows, quarantineRows] = await Promise.all([
        this.prisma.payment.findMany({
          where: {
            status: 'AWAITING_UNIVERSITY',
            acceptUntil: { lte: new Date() },
          },
          orderBy: [{ acceptUntil: 'asc' }, { id: 'asc' }],
          take: 100,
          include: {
            outboxEntries: {
              where: { operation: 'RESOLVE' },
              select: { id: true, status: true },
            },
          },
        }),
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

      const overdue = overdueRows.map((p) => ({
        paymentId: p.id,
        acceptUntil: p.acceptUntil,
        workId: p.outboxEntries[0]?.id ?? null,
        workStatus: p.outboxEntries[0]?.status ?? null,
      }));

      const quarantine = quarantineRows.map((q) => ({
        paymentId: q.paymentId,
        source: q.source,
        reason: q.reason,
        recordedAt: q.recordedAt,
      }));

      return { overdue, quarantine };
    }

    const [overdue, quarantine] = await Promise.all([
      this.db.read(
        `SELECT p.id AS "paymentId", p.accept_until AS "acceptUntil", w.id AS "workId", w.status AS "workStatus"
         FROM payments p LEFT JOIN outbox w ON w.payment_id = p.id AND w.operation = 'RESOLVE'
         WHERE p.status = 'AWAITING_UNIVERSITY' AND p.accept_until <= clock_timestamp()
         ORDER BY p.accept_until, p.id LIMIT 100`,
        [],
      ),
      this.db.read(
        `SELECT payment_id AS "paymentId", source, reason, recorded_at AS "recordedAt"
         FROM settlement_quarantine ORDER BY recorded_at DESC, digest LIMIT 100`,
        [],
      ),
    ]);
    return { overdue, quarantine };
  }

  async record(actor: string, inputCursor: string | null, summary: ReconciliationSummary) {
    if (this.prisma) {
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
      return;
    }

    await this.db.read(
      `INSERT INTO reconciliation_pages (id, actor, input_cursor, next_cursor, matched, quarantined)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), actor, inputCursor, summary.nextCursor, summary.matched, summary.quarantined],
    );
  }
}

export { ReconciliationAdapter as ReconciliationStore };
