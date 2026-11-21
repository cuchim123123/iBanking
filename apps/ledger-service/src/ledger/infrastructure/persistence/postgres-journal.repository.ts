import type { Pool, PoolClient } from 'pg';
import { Journal, JournalEntry } from '../../domain/entities/journal.entity';
import type { JournalRepositoryPort } from '../../application/ports/journal.repository.port';

export class PostgresJournalRepository implements JournalRepositoryPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async findByPaymentId(paymentId: string): Promise<Journal | null> {
    const journalResult = await this.client.query<{
      id: string;
      payment_id: string;
      operation: 'CAPTURE' | 'ADJUSTMENT';
      posted_at: Date;
    }>(
      `SELECT id, payment_id, operation, posted_at
       FROM journals
       WHERE payment_id = $1`,
      [paymentId],
    );

    if (journalResult.rows.length === 0) {
      return null;
    }

    const journalRow = journalResult.rows[0];

    const entriesResult = await this.client.query<{
      account_id: string;
      signed_amount_vnd: string;
      occurred_at: Date;
    }>(
      `SELECT account_id, signed_amount_vnd, occurred_at
       FROM journal_entries
       WHERE journal_id = $1`,
      [journalRow.id],
    );

    const entries = entriesResult.rows.map(
      (entryRow) =>
        new JournalEntry({
          accountId: entryRow.account_id,
          signedAmountVnd: BigInt(entryRow.signed_amount_vnd),
          occurredAt: entryRow.occurred_at,
        }),
    );

    return Journal.reconstitute({
      id: journalRow.id,
      paymentId: journalRow.payment_id,
      operation: journalRow.operation,
      postedAt: journalRow.posted_at,
      entries,
    });
  }

  async save(journal: Journal): Promise<boolean> {
    const inserted = await this.client.query<{ id: string }>(
      `INSERT INTO journals (id, payment_id, operation, posted_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING id`,
      [journal.id, journal.paymentId, journal.operation, journal.postedAt],
    );

    if (inserted.rows.length === 0) {
      return false;
    }

    for (const entry of journal.entries) {
      await this.client.query(
        `INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd, occurred_at)
         VALUES ($1, $2, $3, $4)`,
        [journal.id, entry.accountId, entry.signedAmountVnd.toString(), entry.occurredAt],
      );
    }

    return true;
  }
}
