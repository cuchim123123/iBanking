import type { Pool, PoolClient } from 'pg';
import { Journal, JournalEntry } from '../../domain/entities/journal.entity';
import type { JournalRepositoryPort } from '../../application/ports/journal.repository.port';

export class PostgresJournalRepository implements JournalRepositoryPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async findByPaymentId(paymentId: string): Promise<Journal | null> {
    const result = await this.client.query<{
      id: string;
      payment_id: string;
      operation: 'CAPTURE' | 'ADJUSTMENT';
      posted_at: Date;
      account_id: string | null;
      signed_amount_vnd: string | null;
      occurred_at: Date | null;
    }>(
      `SELECT j.id,
              j.payment_id,
              j.operation,
              j.posted_at,
              e.account_id,
              e.signed_amount_vnd::text AS signed_amount_vnd,
              e.occurred_at
       FROM journals j
       LEFT JOIN journal_entries e ON e.journal_id = j.id
       WHERE j.payment_id = $1
       ORDER BY e.account_id ASC`,
      [paymentId],
    );

    if (result.rows.length === 0) {
      return null;
    }

    const first = result.rows[0]!;
    const entries = result.rows
      .filter(
        (row) =>
          row.account_id !== null && row.signed_amount_vnd !== null && row.occurred_at !== null,
      )
      .map(
        (entryRow) =>
          new JournalEntry({
            accountId: entryRow.account_id!,
            signedAmountVnd: BigInt(entryRow.signed_amount_vnd!),
            occurredAt: entryRow.occurred_at!,
          }),
      );

    return Journal.reconstitute({
      id: first.id,
      paymentId: first.payment_id,
      operation: first.operation,
      postedAt: first.posted_at,
      entries,
    });
  }

  async save(journal: Journal): Promise<boolean> {
    const accountIds = journal.entries.map((entry) => entry.accountId);
    const signedAmounts = journal.entries.map((entry) => entry.signedAmountVnd.toString());
    const occurredAts = journal.entries.map((entry) => entry.occurredAt);

    const inserted = await this.client.query<{ id: string }>(
      `WITH inserted_journal AS (
         INSERT INTO journals (id, payment_id, operation, posted_at)
         VALUES ($1::uuid, $2::uuid, $3, $4)
         ON CONFLICT (payment_id) DO NOTHING
         RETURNING id
       ),
       inserted_entries AS (
         INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd, occurred_at)
         SELECT ij.id, u.account_id, u.signed_amount_vnd, u.occurred_at
         FROM inserted_journal ij
         CROSS JOIN unnest($5::uuid[], $6::bigint[], $7::timestamptz[])
           AS u(account_id, signed_amount_vnd, occurred_at)
         RETURNING 1
       )
       SELECT id FROM inserted_journal`,
      [
        journal.id,
        journal.paymentId,
        journal.operation,
        journal.postedAt,
        accountIds,
        signedAmounts,
        occurredAts,
      ],
    );

    return inserted.rows.length > 0;
  }
}
