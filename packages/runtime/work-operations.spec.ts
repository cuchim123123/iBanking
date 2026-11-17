import { describe, expect, it, vi } from 'vitest';
import type { Postgres } from './postgres';
import { WorkOperations } from './work-operations';

describe('WorkOperations', () => {
  it('queries stalled items using static per-table SQL and allowed lane operations', async () => {
    const read = vi.fn<(sql: string, params?: unknown[]) => Promise<unknown[]>>(async () => []);
    const ops = new WorkOperations({ read } as unknown as Postgres, 'outbox');

    await ops.stalled();

    expect(read).toHaveBeenCalledTimes(1);
    const [sql, params] = read.mock.calls[0] ?? [];
    expect(sql).toContain('FROM outbox WHERE status =');
    expect(params).toEqual([['REVALIDATE', 'RESOLVE', 'RECEIPT']]);
  });

  it('records work_redrives audit metadata and resets stalled work atomically', async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      async query(sql: string, params: unknown[]) {
        executed.push({ sql, params });
        if (executed.length === 1) {
          return { rows: [{ attempts: 7 }] };
        }
        return { rows: [] };
      },
    };
    const db = {
      transaction: vi.fn(async (work: (c: typeof client) => Promise<boolean>) => work(client)),
    } as unknown as Postgres;

    const ops = new WorkOperations(db, 'work');
    await expect(ops.redrive('work-123', 'oncall-1', 'INC-42 recovery')).resolves.toBe(true);

    expect(executed).toHaveLength(3);
    expect(executed[0]?.sql).toContain('FROM work WHERE id = $1');
    expect(executed[0]?.params).toEqual(['work-123', ['DECIDE', 'CALLBACK']]);
    expect(executed[1]?.sql).toContain('INSERT INTO work_redrives');
    expect(executed[1]?.params.slice(1)).toEqual(['work-123', 'oncall-1', 'INC-42 recovery', 7]);
    expect(executed[2]?.sql).toContain('UPDATE work SET status =');
    expect(executed[2]?.params).toEqual(['work-123']);
  });

  it('returns false without inserting redrive audit rows when item is missing or not stalled', async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [] })),
    };
    const db = {
      transaction: vi.fn(async (work: (c: typeof client) => Promise<boolean>) => work(client)),
    } as unknown as Postgres;

    const ops = new WorkOperations(db, 'outbox');
    await expect(ops.redrive('missing-id', 'oncall-1', 'INC-42')).resolves.toBe(false);
    expect(client.query).toHaveBeenCalledTimes(1);
  });

  it('invokes optional onRedrive hook inside the same transaction when paymentId and operation are present', async () => {
    const executed: string[] = [];
    const client = {
      async query(sql: string) {
        executed.push(sql);
        if (executed.length === 1) {
          return {
            rows: [
              {
                attempts: 4,
                paymentId: '22222222-2222-4222-8222-222222222222',
                operation: 'RECEIPT',
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const db = {
      transaction: vi.fn(async (work: (c: typeof client) => Promise<boolean>) => work(client)),
    } as unknown as Postgres;

    const hook = vi.fn(async () => {
      executed.push('ON_REDRIVE_HOOK');
    });
    const ops = new WorkOperations(db, 'outbox');
    await expect(ops.redrive('work-999', 'oncall-2', 'SMTP restored', hook)).resolves.toBe(true);

    expect(hook).toHaveBeenCalledWith(client, {
      workId: 'work-999',
      paymentId: '22222222-2222-4222-8222-222222222222',
      operation: 'RECEIPT',
    });
    expect(executed.at(-1)).toBe('ON_REDRIVE_HOOK');
  });
});
