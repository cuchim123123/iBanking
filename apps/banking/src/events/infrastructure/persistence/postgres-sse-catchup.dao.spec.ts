import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type BankingDomainEvent } from '@ibanking/contracts';
import type { Postgres } from '@ibanking/runtime/postgres';
import { PostgresSseCatchupDao } from './postgres-sse-catchup.dao';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_ID = '44444444-4444-4444-8444-444444444444';

describe('PostgresSseCatchupDao', () => {
  it('loads missed payment and authoritative wallet snapshots when reconnecting with afterSeq', async () => {
    const dbNow = new Date('2026-01-01T00:05:00.000Z');
    const otpExpiresAt = new Date('2026-01-01T00:10:00.000Z');
    const read = vi.fn(async (sql: string) => {
      if (sql.includes('payer_watermarks')) {
        return [{ lastSeq: '15' }];
      }
      if (sql.includes('FROM outbox_events')) {
        return [{ paymentId: PAYMENT_ID, maxSeq: '14' }];
      }
      if (sql.includes('FROM payments p')) {
        return [
          {
            paymentId: PAYMENT_ID,
            invoiceId: INVOICE_ID,
            amountVnd: '2000000',
            status: 'SUCCEEDED',
            failureCode: null,
            deliveryStatus: 'ACCEPTED_BY_SMTP',
            completedAt: dbNow,
            createdAt: dbNow,
            otpExpiresAt,
            dbNow,
          },
        ];
      }
      if (sql.includes('FROM accounts')) {
        return [{ postedBalanceVnd: '8000000', reservedVnd: '0' }];
      }
      return [];
    });

    const dao = new PostgresSseCatchupDao({ read } as unknown as Postgres);
    const result = await dao.loadCatchup(PAYER_ID, '10', 100);

    expect(result.lastSeq).toBe('15');
    expect(result.events).toHaveLength(2);
    expect(result.events[0]).toMatchObject({
      id: '14',
      event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
      data: { paymentId: PAYMENT_ID, status: 'SUCCEEDED', amountVnd: '2000000', payerSeq: '14' },
    });
    expect(result.events[1]).toMatchObject({
      id: '15',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: { postedBalanceVnd: '8000000', availableBalanceVnd: '8000000', payerSeq: '15' },
    });
  });

  it('loads payment + balance on hold-placed/captured/failed-with-hold-release events', async () => {
    const now = new Date('2026-01-01T00:05:00.000Z');
    const read = vi.fn(async (sql: string) => {
      if (sql.includes('FROM payments p')) {
        return [
          {
            paymentId: PAYMENT_ID,
            invoiceId: INVOICE_ID,
            amountVnd: '1500000',
            status: 'FAILED',
            failureCode: 'UNIVERSITY_REJECTED',
            deliveryStatus: 'ACCEPTED_BY_SMTP',
            completedAt: now,
            createdAt: now,
            otpExpiresAt: null,
            dbNow: now,
          },
        ];
      }
      if (sql.includes('FROM accounts')) {
        return [{ postedBalanceVnd: '10000000', reservedVnd: '0' }];
      }
      return [];
    });

    const dao = new PostgresSseCatchupDao({ read } as unknown as Postgres);
    const failedWithRelease: BankingDomainEvent = {
      eventId: EVENT_ID,
      schemaVersion: 1,
      occurredAtUs: '2026-01-01T00:05:00.000000Z',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 3,
      payerId: PAYER_ID,
      payerSeq: '25',
      eventType: 'banking.payment.failed.v1',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        obligationId: INVOICE_ID,
        amountVnd: '1500000',
        status: 'FAILED',
        failureCode: 'UNIVERSITY_REJECTED',
        releasedHold: true,
        completedAt: '2026-01-01T00:05:00.000000Z',
      },
    };

    const events = await dao.loadAuthoritativeSnapshotForEvent(PAYER_ID, failedWithRelease);
    expect(events.map((e) => e.event)).toEqual([
      SSE_EVENT_NAMES.PAYMENT_UPDATED,
      SSE_EVENT_NAMES.BALANCE_UPDATED,
    ]);
  });

  it('executes loadCatchup inside a single REPEATABLE READ snapshot when db.transaction is available', async () => {
    const seenIsolations: Array<string | undefined> = [];
    const clientQuery = vi.fn(async (sql: string) => {
      if (sql.includes('payer_watermarks')) {
        return { rows: [{ lastSeq: '5' }] };
      }
      if (sql.includes('FROM accounts')) {
        return { rows: [{ postedBalanceVnd: '5000000', reservedVnd: '1000000' }] };
      }
      return { rows: [] };
    });
    const db = {
      read: vi.fn(),
      transaction: vi.fn(
        async <T>(
          work: (client: { query: typeof clientQuery }) => Promise<T>,
          isolation?: string,
        ) => {
          seenIsolations.push(isolation);
          return work({ query: clientQuery });
        },
      ),
    } as unknown as Postgres;

    const dao = new PostgresSseCatchupDao(db);
    const catchup = await dao.loadCatchup(PAYER_ID, '5', 50);
    expect(seenIsolations).toEqual(['REPEATABLE READ']);
    expect(catchup.lastSeq).toBe('5');
    expect(catchup.events).toHaveLength(1);
    expect(db.read).not.toHaveBeenCalled();
  });
});
