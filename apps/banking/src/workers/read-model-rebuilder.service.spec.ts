import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import type { Postgres } from '@ibanking/runtime/postgres';
import { Long, type ClientSession, type Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoReadService,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
} from '../database/mongo-read.service';
import { ReadModelRebuilderService } from './read-model-rebuilder.service';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333';
const INVOICE_ID = '44444444-4444-4444-8444-444444444444';
const JOURNAL_ID = '55555555-5555-4555-8555-555555555555';

function cloneBson<T>(value: T): T {
  if (value instanceof Long) {
    return Long.fromBits(value.low, value.high, value.unsigned) as unknown as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneBson(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneBson(v);
    }
    return out as T;
  }
  return value;
}

describe('ReadModelRebuilderService (MongoDB consolidated rebuild)', () => {
  it('takes a REPEATABLE READ write snapshot and rebuilds consolidated MongoDB collections with bumped generation', async () => {
    const seenIsolation: Array<string | undefined> = [];
    const mongoCollections = new Map<string, Array<Record<string, unknown>>>([
      [MONGO_COLLECTIONS.PAYER_WATERMARKS, [{ _id: PAYER_ID, payerId: PAYER_ID, generation: 2 }]],
      [
        MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
        [
          {
            _id: PAYMENT_ID,
            paymentId: PAYMENT_ID,
            student: { beneficiaryNameAtPayment: 'Historic Frozen Name' },
          },
        ],
      ],
    ]);

    const fakeDb = {
      collection(name: string) {
        return {
          find() {
            const list = mongoCollections.get(name) ?? [];
            return { toArray: async () => cloneBson(list) };
          },
          async deleteMany() {
            mongoCollections.set(name, []);
          },
          async insertMany(docs: Array<Record<string, unknown>>) {
            const existing = mongoCollections.get(name) ?? [];
            existing.push(...cloneBson(docs));
            mongoCollections.set(name, existing);
          },
        };
      },
    } as unknown as Db;

    const writeClient = {
      async query(sql: string) {
        if (sql.includes('FROM customers c')) {
          return {
            rows: [
              {
                customerId: PAYER_ID,
                accountId: ACCOUNT_ID,
                username: 'demo',
                fullName: 'Demo Payer',
                email: 'payer@example.test',
                phone: '0000000000',
                updatedAt: new Date('2026-11-16T00:00:00.000Z'),
              },
            ],
          };
        }
        if (sql.includes('FROM payments p')) {
          return {
            rows: [
              {
                paymentId: PAYMENT_ID,
                payerId: PAYER_ID,
                invoiceId: INVOICE_ID,
                mssv: 'STU001',
                amountVnd: '800000',
                status: 'SUCCEEDED',
                failureCode: null,
                otpDeliveryStatus: 'ACCEPTED_BY_SMTP',
                otpExpiresAt: new Date('2026-11-16T00:05:00.000Z'),
                createdAt: new Date('2026-11-16T00:00:00.000Z'),
                createdAtUs: '2026-11-16T00:00:00.000000Z',
                completedAt: new Date('2026-11-16T00:01:00.000Z'),
                completedAtUs: '2026-11-16T00:01:00.000123Z',
                journalId: JOURNAL_ID,
                version: 4,
              },
            ],
          };
        }
        if (sql.includes('FROM email_deliveries')) {
          return {
            rows: [
              {
                kind: 'RECEIPT_EMAIL',
                paymentId: PAYMENT_ID,
                status: 'ACCEPTED_BY_SMTP',
                lastError: null,
              },
            ],
          };
        }
        if (sql.includes('FROM outbox_events')) {
          return {
            rows: [
              {
                eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
                eventType: 'banking.payment.initiated.v1',
                aggregateType: 'Payment',
                aggregateId: PAYMENT_ID,
                aggregateVersion: 1,
                payload: {
                  eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
                  schemaVersion: 1,
                  aggregateType: 'Payment',
                  aggregateId: PAYMENT_ID,
                  aggregateVersion: 1,
                  payerId: PAYER_ID,
                  payerSeq: '1',
                  occurredAtUs: '2026-11-16T00:00:00.000000Z',
                  eventType: 'banking.payment.initiated.v1',
                  payload: {
                    paymentId: PAYMENT_ID,
                    payerId: PAYER_ID,
                    accountId: ACCOUNT_ID,
                    obligationId: INVOICE_ID,
                    obligationVersion: '1',
                    mssv: 'STU001',
                    amountVnd: '800000',
                    recipientEmail: 'payer@example.test',
                    termsVersion: 'v1',
                    otpDeliveryStatus: 'REQUESTED',
                    status: 'PENDING_OTP',
                    otpExpiresAt: '2026-11-16T00:05:00.000000Z',
                    createdAt: '2026-11-16T00:00:00.000000Z',
                  },
                },
              },
            ],
          };
        }
        if (sql.includes('FROM payer_watermarks')) {
          return { rows: [{ payerId: PAYER_ID, lastSeq: '5' }] };
        }
        return { rows: [] };
      },
    } as unknown as PoolClient;

    const writeDb = {
      transaction: async <T>(
        work: (client: PoolClient) => Promise<T>,
        isolation?: 'READ COMMITTED' | 'REPEATABLE READ',
      ) => {
        seenIsolation.push(isolation);
        return work(writeClient);
      },
    } as unknown as Postgres;

    const mongoRead = {
      isConfigured: () => true,
      ensureIndexes: async () => undefined,
      withTransaction: async <T>(work: (session: ClientSession, db: Db) => Promise<T>) =>
        work({} as ClientSession, fakeDb),
    } as unknown as MongoReadService;

    const service = new ReadModelRebuilderService(writeDb, mongoRead);
    const summary = await service.rebuild({
      fetchStudents: async () => [
        {
          mssv: 'STU001',
          fullName: 'Updated Current Name',
          faculty: 'Computer Engineering',
          enrollmentStatus: 'ACTIVE',
          studentVersion: 3,
          updatedAt: '2026-11-16T00:02:00.000000Z',
        },
      ],
      fetchObligations: async () => [
        {
          obligationId: INVOICE_ID,
          mssv: 'STU001',
          amountVnd: '800000',
          version: '1',
          status: 'PAID',
        },
      ],
    });

    expect(seenIsolation).toEqual(['REPEATABLE READ']);
    expect(summary).toEqual({
      customers: 1,
      students: 1,
      tuitions: 1,
      paymentStatuses: 1,
      paymentHistories: 1,
      timelineSteps: 1,
      watermarks: 1,
      processedEvents: 1,
    });

    const cases = mongoCollections.get(
      MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
    ) as unknown as PaymentHistoryCaseDocument[];
    expect(cases).toHaveLength(1);
    expect(cases[0]?.student.beneficiaryNameAtPayment).toBe('Historic Frozen Name');
    expect(cases[0]?.student.currentFullName).toBe('Updated Current Name');
    expect(cases[0]?.student.faculty).toBe('Computer Engineering');
    expect(cases[0]?.tuition.status).toBe('PAID');
    expect(cases[0]?.journalId).toBe(JOURNAL_ID);

    const wms = mongoCollections.get(
      MONGO_COLLECTIONS.PAYER_WATERMARKS,
    ) as unknown as PayerProjectionWatermarkDocument[];
    expect(wms[0]?.generation).toBe(3);
    expect(wms[0]?.maxContiguousSeq.toString()).toBe('5');
  });

  it('rejects rebuild when MONGO_READ_URI is omitted', async () => {
    const service = new ReadModelRebuilderService(
      {} as Postgres,
      { isConfigured: () => false } as MongoReadService,
    );
    await expect(service.rebuild()).rejects.toThrow(
      'MONGO_READ_URI is required to rebuild read projections',
    );
  });
});
