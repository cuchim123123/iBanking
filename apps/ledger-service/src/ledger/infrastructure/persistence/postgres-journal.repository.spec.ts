import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { Journal } from '../../domain/entities/journal.entity';
import { PostgresJournalRepository } from './postgres-journal.repository';

describe('PostgresJournalRepository', () => {
  it('saves journal and all entries in a single atomic CTE + unnest query (eliminates N+1 inserts)', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'j-1' }] });
    const repo = new PostgresJournalRepository({ query } as unknown as PoolClient);

    const journal = Journal.createCapture({
      id: '01955555-5555-7555-8555-555555555555',
      paymentId: '01966666-6666-7666-8666-666666666666',
      payerAccountId: '01977777-7777-7777-8777-777777777777',
      clearingAccountId: '00000000-0000-4000-8000-000000000001',
      amountVnd: 750_000n,
    });

    const saved = await repo.save(journal);

    expect(saved).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain('WITH inserted_journal AS');
    expect(sql).toContain('unnest(');
    expect(params[4]).toHaveLength(2);
    expect(params[5]).toEqual(['-750000', '750000']);
  });

  it('loads journal and entries in a single LEFT JOIN query', async () => {
    const postedAt = new Date('2026-11-24T12:00:00.000Z');
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          id: 'j-1',
          payment_id: 'p-1',
          operation: 'CAPTURE',
          posted_at: postedAt,
          account_id: 'acc-1',
          signed_amount_vnd: '-500000',
          occurred_at: postedAt,
        },
        {
          id: 'j-1',
          payment_id: 'p-1',
          operation: 'CAPTURE',
          posted_at: postedAt,
          account_id: 'acc-2',
          signed_amount_vnd: '500000',
          occurred_at: postedAt,
        },
      ],
    });
    const repo = new PostgresJournalRepository({ query } as unknown as PoolClient);

    const loaded = await repo.findByPaymentId('p-1');

    expect(query).toHaveBeenCalledTimes(1);
    expect(loaded).not.toBeNull();
    expect(loaded?.entries).toHaveLength(2);
    expect(loaded?.isBalanced()).toBe(true);
  });
});
