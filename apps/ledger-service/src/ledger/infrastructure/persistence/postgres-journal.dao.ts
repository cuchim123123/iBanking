import type { Pool } from 'pg';
import type { JournalReadPort, JournalReadView } from '../../application/ports/journal-read.port';

export class PostgresJournalDao implements JournalReadPort {
  constructor(private readonly pool: Pool) {}

  async findByPaymentId(paymentId: string): Promise<JournalReadView | null> {
    const {
      rows: [row],
    } = await this.pool.query<{
      id: string;
      payment_id: string;
      operation: JournalReadView['operation'];
      posted_at: Date;
      entries: JournalReadView['entries'];
    }>(
      `SELECT j.id, j.payment_id, j.operation, j.posted_at,
              COALESCE(jsonb_agg(jsonb_build_object(
                'accountId', e.account_id, 'signedAmountVnd', e.signed_amount_vnd::text
              ) ORDER BY e.account_id) FILTER (WHERE e.account_id IS NOT NULL), '[]') AS entries
       FROM journals j
       LEFT JOIN journal_entries e ON e.journal_id = j.id
       WHERE j.payment_id = $1
       GROUP BY j.id`,
      [paymentId],
    );
    if (!row) return null;
    return {
      journalId: row.id,
      paymentId: row.payment_id,
      operation: row.operation,
      postedAtIso: row.posted_at.toISOString(),
      entries: row.entries,
    };
  }
}
