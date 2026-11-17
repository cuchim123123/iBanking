import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma.service';
import { PrismaCustomerAdminAdapter } from './prisma-customer-admin.adapter';

describe('PrismaCustomerAdminAdapter', () => {
  const customerId = '8ac7c32e-5440-4fb9-afd3-e6b6f494186a';
  const accountId = '4c6fec81-dc9d-4491-bdcf-0a88946a28c9';

  it('acquires customers FOR NO KEY UPDATE before accounts FOR NO KEY UPDATE and retries 40P01 deadlocks', async () => {
    const rawSqlOrder: string[] = [];
    let txAttempts = 0;

    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        rawSqlOrder.push(sql);
        if (sql.includes('FROM customers')) {
          return [
            {
              id: customerId,
              username: 'demo',
              fullName: 'Demo Payer',
              phone: '0901234567',
              email: 'demo@example.test',
            },
          ];
        }
        if (sql.includes('FROM accounts')) {
          return [
            {
              id: accountId,
              posted_balance_vnd: 1_000_000n,
              reserved_vnd: 200_000n,
            },
          ];
        }
        return [];
      }),
      $queryRawUnsafe: vi.fn(async (sql: string) => {
        if (sql.includes('MAX(aggregate_version)')) {
          return [{ nextVersion: 2 }];
        }
        if (sql.includes('INSERT INTO payer_watermarks')) {
          return [{ payerSeq: '4', occurredAtUs: '2026-11-17T01:00:00.000000Z' }];
        }
        return [];
      }),
      $executeRawUnsafe: vi.fn(async () => 1),
      customer: {
        update: vi.fn(async () => ({})),
      },
      account: {
        update: vi.fn(async () => ({})),
      },
    };

    const prisma = {
      $transaction: vi.fn(async <T>(fn: (client: typeof tx) => Promise<T>) => {
        txAttempts += 1;
        if (txAttempts === 1) {
          throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        }
        return fn(tx);
      }),
    } as unknown as PrismaService;

    const adapter = new PrismaCustomerAdminAdapter(prisma);
    const updated = await adapter.updateCustomerAccount(customerId, (account) => {
      account.setPostedBalance('1500000');
    });

    expect(txAttempts).toBe(2);
    expect(updated?.postedBalanceVnd).toBe('1500000');
    expect(rawSqlOrder).toHaveLength(2);
    expect(rawSqlOrder[0]).toContain('FROM customers');
    expect(rawSqlOrder[0]).toContain('FOR NO KEY UPDATE');
    expect(rawSqlOrder[1]).toContain('FROM accounts');
    expect(rawSqlOrder[1]).toContain('FOR NO KEY UPDATE');
  });
});
