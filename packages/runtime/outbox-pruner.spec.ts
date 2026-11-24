import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { OutboxRetentionPruner } from './outbox-pruner';

describe('OutboxRetentionPruner', () => {
  it('rejects disallowed table names to prevent SQL injection', () => {
    expect(
      () =>
        new OutboxRetentionPruner({
          pool: {} as Pool,
          tableName: 'payments; DROP TABLE payments;--',
        }),
    ).toThrow(/Disallowed outbox table name/);
  });

  it('prunes aged rows under a transaction-scoped advisory lock', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ acquired: true }] }) // pg_try_advisory_xact_lock
      .mockResolvedValueOnce({ rowCount: 42 }) // DELETE
      .mockResolvedValueOnce({ rows: [] }); // COMMIT
    const release = vi.fn();
    const pool = {
      connect: vi.fn().mockResolvedValue({ query, release }),
    } as unknown as Pool;

    const pruner = new OutboxRetentionPruner({
      pool,
      tableName: 'payment_outbox_events',
      retentionHours: 24,
      batchSize: 500,
    });

    const deleted = await pruner.pruneOnce();
    expect(deleted).toBe(42);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM payment_outbox_events'),
      [24, 500],
    );
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('skips deletion cleanly when another replica holds the transaction advisory lock', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ acquired: false }] }) // lock busy
      .mockResolvedValueOnce({ rows: [] }); // ROLLBACK
    const release = vi.fn();
    const pool = {
      connect: vi.fn().mockResolvedValue({ query, release }),
    } as unknown as Pool;

    const pruner = new OutboxRetentionPruner({
      pool,
      tableName: 'account_outbox_events',
    });

    const deleted = await pruner.pruneOnce();
    expect(deleted).toBe(0);
    expect(query).toHaveBeenCalledTimes(3);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
