import { randomUUID } from 'node:crypto';
import type { Postgres } from '../../../../../packages/runtime/postgres';
import type { ReconciliationAuditPort, ReconciliationSummary } from '../application/commands/reconcile-terminals/reconcile-terminals.handler';

export class ReconciliationStore implements ReconciliationAuditPort {
  constructor(private readonly db: Postgres) {}

  async status() {
    const [overdue, quarantine] = await Promise.all([
      this.db.read(
        `SELECT p.id AS "paymentId", p.accept_until AS "acceptUntil", w.id AS "workId", w.status AS "workStatus"
         FROM payments p LEFT JOIN outbox w ON w.payment_id = p.id AND w.operation = 'RESOLVE'
         WHERE p.status = 'AWAITING_UNIVERSITY' AND p.accept_until <= clock_timestamp()
         ORDER BY p.accept_until, p.id LIMIT 100`, [],
      ),
      this.db.read(
        `SELECT payment_id AS "paymentId", source, reason, recorded_at AS "recordedAt"
         FROM settlement_quarantine ORDER BY recorded_at DESC, digest LIMIT 100`, [],
      ),
    ]);
    return { overdue, quarantine };
  }

  async record(actor: string, inputCursor: string | null, summary: ReconciliationSummary) {
    await this.db.read(
      `INSERT INTO reconciliation_pages (id, actor, input_cursor, next_cursor, matched, quarantined)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), actor, inputCursor, summary.nextCursor, summary.matched, summary.quarantined],
    );
  }
}
