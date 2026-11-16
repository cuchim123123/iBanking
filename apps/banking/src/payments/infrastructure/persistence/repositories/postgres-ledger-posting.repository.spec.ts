import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { PostgresLedgerPostingRepository } from './postgres-ledger-posting.repository';

describe('PostgresLedgerPostingRepository', () => {
  const repository = new PostgresLedgerPostingRepository();

  describe('executeCapture', () => {
    it('successfully records a double-entry balanced capture', async () => {
      const queries: Array<{ sql: string; values?: unknown[] }> = [];
      const client = {
        query: vi.fn(async (sql: string, values?: unknown[]) => {
          queries.push({ sql, values });
          if (sql.includes("role = 'TUITION_POSTING'")) {
            return { rows: [{ id: 'posting-account-id' }], rowCount: 1 };
          }
          if (sql.includes('UPDATE accounts SET posted_balance_vnd')) {
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('INSERT INTO journals')) {
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('INSERT INTO journal_entries')) {
            return { rows: [], rowCount: 2 };
          }
          return { rows: [], rowCount: 0 };
        }),
      } as unknown as PoolClient;

      const journalId = await repository.executeCapture(client, {
        paymentId: 'payment-123',
        accountId: 'payer-acc-456',
        holdAmount: 800000n,
      });

      expect(journalId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(client.query).toHaveBeenCalledTimes(4);
      const journalQuery = queries.find((q) => q.sql.includes('INSERT INTO journals'));
      expect(journalQuery?.sql).toContain("'CAPTURE'");
      expect(journalQuery?.values).toContain('payment-123');
      expect(journalQuery?.values).toContain(journalId);

      const entryQuery = queries.find((q) => q.sql.includes('INSERT INTO journal_entries'));
      expect(entryQuery?.values).toContain(-800000n);
      expect(entryQuery?.values).toContain(800000n);
      expect(entryQuery?.values).toContain('posting-account-id');
      expect(entryQuery?.values).toContain('payer-acc-456');
    });

    it('throws error when TUITION_POSTING account is missing', async () => {
      const client = {
        query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
      } as unknown as PoolClient;

      await expect(
        repository.executeCapture(client, {
          paymentId: 'payment-123',
          accountId: 'payer-acc-456',
          holdAmount: 800000n,
        }),
      ).rejects.toThrow('TUITION_POSTING account missing');
    });

    it('throws error when capture has no covered hold (rowCount = 0)', async () => {
      const client = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes("role = 'TUITION_POSTING'")) {
            return { rows: [{ id: 'posting-account-id' }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }),
      } as unknown as PoolClient;

      await expect(
        repository.executeCapture(client, {
          paymentId: 'payment-123',
          accountId: 'payer-acc-456',
          holdAmount: 800000n,
        }),
      ).rejects.toThrow('Capture has no covered hold');
    });
  });

  describe('releaseReservation', () => {
    it('releases reserved balance and removes obligation guard', async () => {
      const queries: Array<{ sql: string; values?: unknown[] }> = [];
      const client = {
        query: vi.fn(async (sql: string, values?: unknown[]) => {
          queries.push({ sql, values });
          if (sql.includes('UPDATE accounts SET reserved_vnd')) {
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('DELETE FROM obligation_guards')) {
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }),
      } as unknown as PoolClient;

      const result = await repository.releaseReservation(client, {
        paymentId: 'payment-123',
        accountId: 'payer-acc-456',
        amountVnd: '800000',
      });

      expect(result).toBe(true);
      expect(client.query).toHaveBeenCalledTimes(2);
      const guardDelete = queries.find((q) => q.sql.includes('DELETE FROM obligation_guards'));
      expect(guardDelete?.values).toEqual(['payment-123']);
    });

    it('returns false if reserved funds were not available to release', async () => {
      const client = {
        query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
      } as unknown as PoolClient;

      const result = await repository.releaseReservation(client, {
        paymentId: 'payment-123',
        accountId: 'payer-acc-456',
        amountVnd: '800000',
      });

      expect(result).toBe(false);
      expect(client.query).toHaveBeenCalledTimes(1);
    });
  });
});
