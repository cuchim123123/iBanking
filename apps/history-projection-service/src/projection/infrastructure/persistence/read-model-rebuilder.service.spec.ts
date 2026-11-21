import { describe, expect, it, vi } from 'vitest';
import type { HistoryProjectionConfig } from '@ibanking/runtime/config';
import { Long } from 'mongodb';
import { MONGO_COLLECTIONS, type MongoReadService } from './mongo-read.service';
import { ReadModelRebuilderService } from './read-model-rebuilder.service';

describe('ReadModelRebuilderService', () => {
  it('rebuilds customer snapshots, payment history cases, watermarks, and generation numbers atomically', async () => {
    const inserted = new Map<string, unknown[]>();
    const fakeCollection = (name: string) => ({
      find: vi.fn(() => ({
        toArray: vi.fn(async () =>
          name === MONGO_COLLECTIONS.PAYER_WATERMARKS
            ? [{ payerId: 'payer-1', generation: 2 }]
            : [],
        ),
      })),
      deleteMany: vi.fn(async () => ({ deletedCount: 0 })),
      insertMany: vi.fn(async (docs: unknown[]) => {
        inserted.set(name, docs);
        return { insertedCount: docs.length };
      }),
    });

    const fakeMongo = {
      isConfigured: () => true,
      withTransaction: vi.fn(async (fn) =>
        fn({}, { collection: fakeCollection } as unknown as never),
      ),
    } as unknown as MongoReadService;

    const service = new ReadModelRebuilderService({} as HistoryProjectionConfig, fakeMongo);
    const summary = await service.rebuildFromSnapshot({
      customers: [
        {
          customerId: 'payer-1',
          accountId: 'acc-1',
          username: 'demo',
          fullName: 'Demo Payer',
          email: 'payer@example.test',
          phone: '0900000000',
          version: 3,
        },
      ],
      payments: [
        {
          paymentId: 'pay-1',
          payerId: 'payer-1',
          obligationId: 'obl-1',
          obligationVersion: '1',
          studentId: 'DEMO001',
          studentName: 'Demo Student',
          amountVnd: '9007199254740993',
          status: 'SUCCEEDED',
          failureCode: null,
          otpDeliveryStatus: 'ACCEPTED_BY_SMTP',
          otpExpiresAt: new Date('2026-11-22T00:05:00.000Z'),
          createdAt: new Date('2026-11-22T00:00:00.000Z'),
          createdAtIso: '2026-11-22T00:00:00.123456Z',
          completedAt: new Date('2026-11-22T00:01:00.000Z'),
          completedAtIso: '2026-11-22T00:01:00.654321Z',
          version: 5,
        },
      ],
      journalsByPaymentId: new Map([['pay-1', 'journal-1']]),
      emailDeliveries: [
        { kind: 'RECEIPT_EMAIL', paymentId: 'pay-1', status: 'ACCEPTED_BY_SMTP', lastError: null },
      ],
      watermarks: [{ payerId: 'payer-1', lastSeq: '7' }],
      outboxEvents: [],
    });

    expect(summary).toEqual({
      customers: 1,
      paymentStatuses: 1,
      paymentHistories: 1,
      timelineSteps: 0,
      watermarks: 1,
      processedEvents: 0,
    });

    const cases = inserted.get(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES) as Array<{
      amountVnd: Long;
      amountVndText: string;
      postedAtIso: string;
      journalId: string;
      _sources: { projectionGeneration: number };
    }>;
    expect(cases).toHaveLength(1);
    expect(cases[0]?.amountVndText).toBe('9007199254740993');
    expect(cases[0]?.amountVnd.toString()).toBe('9007199254740993');
    expect(cases[0]?.postedAtIso).toBe('2026-11-22T00:01:00.654321Z');
    expect(cases[0]?.journalId).toBe('journal-1');
    expect(cases[0]?._sources.projectionGeneration).toBe(3);

    const watermarks = inserted.get(MONGO_COLLECTIONS.PAYER_WATERMARKS) as Array<{
      generation: number;
      maxContiguousSeq: Long;
    }>;
    expect(watermarks[0]?.generation).toBe(3);
    expect(watermarks[0]?.maxContiguousSeq.toString()).toBe('7');
  });
});
