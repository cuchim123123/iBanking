import { describe, expect, it } from 'vitest';
import type {
  BankingDomainEvent,
  StudentDomainEvent,
  TuitionDomainEvent,
} from '@ibanking/contracts';
import { Long, type ClientSession, type Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoReadService,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
  type ProcessedEventDocument,
  type StudentSnapshotDocument,
  type TuitionSnapshotDocument,
} from '../../../../database/mongo-read.service';
import { buildProjectedTimelineStep } from '../../../application/commands/project-domain-event/timeline-step.mapper';
import { MongoPaymentProjectionRepository } from './mongo-payment-projection.repository';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333';
const PAYMENT_ID_2 = '33333333-3333-4333-8333-333333333334';
const OBLIGATION_ID = '44444444-4444-4444-8444-444444444444';
const OBLIGATION_ID_2 = '44444444-4444-4444-8444-444444444445';
const JOURNAL_ID = '55555555-5555-4555-8555-555555555555';
const SETTLEMENT_ID = '66666666-6666-4666-8666-666666666666';

function deepGet(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object' && key in acc) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function deepSet(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const k = parts[i]!;
    if (!curr[k] || typeof curr[k] !== 'object') {
      curr[k] = {};
    }
    curr = curr[k] as Record<string, unknown>;
  }
  curr[parts[parts.length - 1]!] = value;
}

function matchesFilter(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or' && Array.isArray(expected)) {
      if (!expected.some((sub) => matchesFilter(doc, sub as Record<string, unknown>))) {
        return false;
      }
      continue;
    }
    if (deepGet(doc, key) !== expected) {
      return false;
    }
  }
  return true;
}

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

function createInMemoryMongoRead() {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  const table = <T extends Record<string, unknown>>(name: string): Map<string, T> => {
    let col = store.get(name);
    if (!col) {
      col = new Map();
      store.set(name, col);
    }
    return col as unknown as Map<string, T>;
  };

  const fakeDb = {
    collection<T extends Record<string, unknown>>(name: string) {
      const m = table<T>(name);
      return {
        async findOne(filter: Record<string, unknown>) {
          for (const doc of m.values()) {
            if (matchesFilter(doc, filter)) return cloneBson(doc);
          }
          return null;
        },
        find(filter: Record<string, unknown>) {
          const items = [...m.values()]
            .filter((doc) => matchesFilter(doc, filter))
            .map((doc) => cloneBson(doc));
          return {
            async toArray() {
              return items;
            },
          };
        },
        async insertOne(doc: T & { _id: string }) {
          m.set(doc._id, cloneBson(doc));
        },
        async replaceOne(
          filter: Record<string, unknown>,
          doc: T & { _id?: string },
          options?: { upsert?: boolean },
        ) {
          const id = String(filter['_id'] ?? doc._id);
          if (m.has(id) || options?.upsert) {
            m.set(id, { ...cloneBson(doc), _id: id } as T);
          }
        },
        async updateOne(
          filter: Record<string, unknown>,
          update: { $set?: Record<string, unknown> },
        ) {
          for (const [id, existing] of m.entries()) {
            if (matchesFilter(existing, filter)) {
              const clone = cloneBson(existing);
              if (update.$set) {
                for (const [path, value] of Object.entries(update.$set)) {
                  deepSet(clone, path, cloneBson(value));
                }
              }
              m.set(id, clone);
              break;
            }
          }
        },
        async updateMany(
          filter: Record<string, unknown>,
          update: { $set?: Record<string, unknown> },
        ) {
          for (const [id, existing] of m.entries()) {
            if (matchesFilter(existing, filter)) {
              const clone = cloneBson(existing);
              if (update.$set) {
                for (const [path, value] of Object.entries(update.$set)) {
                  deepSet(clone, path, cloneBson(value));
                }
              }
              m.set(id, clone);
            }
          }
        },
      };
    },
  } as unknown as Db;

  const mongoRead = {
    isConfigured: () => true,
    async withTransaction<T>(work: (session: ClientSession, db: Db) => Promise<T>): Promise<T> {
      return work({} as ClientSession, fakeDb);
    },
  } as unknown as MongoReadService;

  return {
    mongoRead,
    cases: () =>
      table<PaymentHistoryCaseDocument & Record<string, unknown>>(
        MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
      ),
    students: () =>
      table<StudentSnapshotDocument & Record<string, unknown>>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS),
    tuitions: () =>
      table<TuitionSnapshotDocument & Record<string, unknown>>(MONGO_COLLECTIONS.TUITION_SNAPSHOTS),
    watermarks: () =>
      table<PayerProjectionWatermarkDocument & Record<string, unknown>>(
        MONGO_COLLECTIONS.PAYER_WATERMARKS,
      ),
    processed: () =>
      table<ProcessedEventDocument & Record<string, unknown>>(MONGO_COLLECTIONS.PROCESSED_EVENTS),
  };
}

describe('MongoPaymentProjectionRepository', () => {
  it('converges out-of-order Banking, Tuition, and Student events, advances contiguous watermarks, and freezes beneficiaryNameAtPayment', async () => {
    const harness = createInMemoryMongoRead();
    const repo = new MongoPaymentProjectionRepository(harness.mongoRead);

    const project = (event: BankingDomainEvent | TuitionDomainEvent | StudentDomainEvent) =>
      repo.applyEvent(event, buildProjectedTimelineStep(event));

    // 1. Student registered first
    await project({
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      schemaVersion: 1,
      eventType: 'student.registered.v1',
      aggregateType: 'Student',
      aggregateId: 'STU001',
      aggregateVersion: 1,
      occurredAtUs: '2026-11-16T01:00:00.000001Z',
      payload: {
        mssv: 'STU001',
        fullName: 'Nguyen Van A',
        faculty: 'Computer Science',
        enrollmentStatus: 'ACTIVE',
        studentVersion: 1,
        updatedAt: '2026-11-16T01:00:00.000001Z',
      },
    });

    // 2. Tuition issued
    await project({
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      schemaVersion: 1,
      eventType: 'tuition.obligation.issued.v1',
      aggregateType: 'TuitionObligation',
      aggregateId: OBLIGATION_ID,
      aggregateVersion: 1,
      occurredAtUs: '2026-11-16T01:00:01.000001Z',
      payload: {
        obligationId: OBLIGATION_ID,
        mssv: 'STU001',
        amountVnd: '9007199254740993',
        version: 'v1',
        status: 'OPEN',
        tuitionVersion: 1,
        updatedAt: '2026-11-16T01:00:01.000001Z',
      },
    });

    // 3. Out-of-order delivery recorded (seq 3 before seq 1 & seq 2)
    const seq3Res = await project({
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3',
      schemaVersion: 1,
      eventType: 'banking.email.delivery-recorded.v1',
      aggregateType: 'EmailJob',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 2,
      payerId: PAYER_ID,
      payerSeq: '3',
      occurredAtUs: '2026-11-16T01:00:04.000001Z',
      payload: {
        kind: 'RECEIPT_EMAIL',
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        status: 'ACCEPTED_BY_SMTP',
        deliveryVersion: 1,
        recordedAt: '2026-11-16T01:00:04.000001Z',
      },
    });
    expect(seq3Res).toEqual({ applied: true, maxContiguousSeq: 0n });

    // 4. Seq 2 captured arrives before seq 1 initiated
    const seq2Res = await project({
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
      schemaVersion: 1,
      eventType: 'banking.payment.captured.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 4,
      payerId: PAYER_ID,
      payerSeq: '2',
      occurredAtUs: '2026-11-16T01:00:03.000001Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID,
        mssv: 'STU001',
        amountVnd: '9007199254740993',
        recipientEmail: 'payer@example.test',
        journalId: JOURNAL_ID,
        completedAt: '2026-11-16T01:00:03.123456Z',
      },
    });
    expect(seq2Res).toEqual({ applied: true, maxContiguousSeq: 0n });

    // 5. Seq 1 initiated closes the gap -> watermark jumps cleanly to 3n without regressing status or receipt
    const seq1Res = await project({
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      schemaVersion: 1,
      eventType: 'banking.payment.initiated.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T01:00:02.000001Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID,
        obligationVersion: 'v1',
        mssv: 'STU001',
        amountVnd: '9007199254740993',
        recipientEmail: 'payer@example.test',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T01:05:02.000001Z',
        createdAt: '2026-11-16T01:00:02.000001Z',
      },
    });
    expect(seq1Res).toEqual({ applied: true, maxContiguousSeq: 3n });

    // Duplicate replay returns applied=false and leaves state intact
    const replay = await project({
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      schemaVersion: 1,
      eventType: 'banking.payment.initiated.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T01:00:02.000001Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID,
        obligationVersion: 'v1',
        mssv: 'STU001',
        amountVnd: '9007199254740993',
        recipientEmail: 'payer@example.test',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T01:05:02.000001Z',
        createdAt: '2026-11-16T01:00:02.000001Z',
      },
    });
    expect(replay).toEqual({ applied: false, maxContiguousSeq: 3n });

    // 6. Tuition obligation settled event
    await project({
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      schemaVersion: 1,
      eventType: 'tuition.obligation.settled.v1',
      aggregateType: 'TuitionObligation',
      aggregateId: OBLIGATION_ID,
      aggregateVersion: 3,
      occurredAtUs: '2026-11-16T01:00:03.500000Z',
      payload: {
        obligationId: OBLIGATION_ID,
        mssv: 'STU001',
        paymentId: PAYMENT_ID,
        bankId: 'IBANK-VN',
        settlementId: SETTLEMENT_ID,
        amountVnd: '9007199254740993',
        tuitionStatus: 'PAID',
        tuitionVersion: 3,
        settledAt: '2026-11-16T01:00:03.500000Z',
      },
    });

    const caseBeforeRename = harness.cases().get(PAYMENT_ID);
    expect(caseBeforeRename?.status).toBe('SUCCEEDED');
    expect(caseBeforeRename?.postedAtIso).toBe('2026-11-16T01:00:03.123456Z');
    expect(caseBeforeRename?.amountVnd?.toString()).toBe('9007199254740993');
    expect(caseBeforeRename?.receiptDeliveryStatus).toBe('ACCEPTED_BY_SMTP');
    expect(caseBeforeRename?.tuition.status).toBe('PAID');
    expect(caseBeforeRename?.student.beneficiaryNameAtPayment).toBe('Nguyen Van A');
    expect(caseBeforeRename?.student.currentFullName).toBe('Nguyen Van A');

    // 7. Student profile updated later -> historical payment keeps beneficiaryNameAtPayment frozen
    // while updating currentFullName, faculty, and enrollmentStatus
    await project({
      eventId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
      schemaVersion: 1,
      eventType: 'student.profile-updated.v1',
      aggregateType: 'Student',
      aggregateId: 'STU001',
      aggregateVersion: 2,
      occurredAtUs: '2026-11-16T02:00:00.000001Z',
      payload: {
        mssv: 'STU001',
        fullName: 'Nguyen Van A (Renamed)',
        faculty: 'Information Systems',
        enrollmentStatus: 'SUSPENDED',
        studentVersion: 2,
        updatedAt: '2026-11-16T02:00:00.000001Z',
      },
    });

    const caseAfterRename = harness.cases().get(PAYMENT_ID);
    expect(caseAfterRename?.student.beneficiaryNameAtPayment).toBe('Nguyen Van A');
    expect(caseAfterRename?.student.currentFullName).toBe('Nguyen Van A (Renamed)');
    expect(caseAfterRename?.student.faculty).toBe('Information Systems');
    expect(caseAfterRename?.student.enrollmentStatus).toBe('SUSPENDED');

    // 8. Subsequent payment after rename captures the updated beneficiary name
    await project({
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4',
      schemaVersion: 1,
      eventType: 'banking.payment.initiated.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID_2,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '4',
      occurredAtUs: '2026-11-16T02:05:00.000001Z',
      payload: {
        paymentId: PAYMENT_ID_2,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID_2,
        obligationVersion: 'v1',
        mssv: 'STU001',
        amountVnd: '500000',
        recipientEmail: 'payer@example.test',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T02:10:00.000001Z',
        createdAt: '2026-11-16T02:05:00.000001Z',
      },
    });
    const newCase = harness.cases().get(PAYMENT_ID_2);
    expect(newCase?.student.beneficiaryNameAtPayment).toBe('Nguyen Van A (Renamed)');
    expect(newCase?.student.currentFullName).toBe('Nguyen Van A (Renamed)');
  });

  it('populates studentName and tuition status lifecycle from Banking-only events without external Debezium CDC', async () => {
    const harness = createInMemoryMongoRead();
    const repo = new MongoPaymentProjectionRepository(harness.mongoRead);
    const project = (event: BankingDomainEvent) =>
      repo.applyEvent(event, buildProjectedTimelineStep(event));

    await project({
      eventId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      schemaVersion: 1,
      eventType: 'banking.payment.initiated.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T03:00:00.000001Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID,
        obligationVersion: 'v1',
        mssv: '522H0001',
        studentName: 'Le Thi REST',
        amountVnd: '1200000',
        recipientEmail: 'payer@example.test',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T03:05:00.000001Z',
        createdAt: '2026-11-16T03:00:00.000001Z',
      },
    });
    expect(harness.cases().get(PAYMENT_ID)?.student.beneficiaryNameAtPayment).toBe('Le Thi REST');
    expect(harness.cases().get(PAYMENT_ID)?.tuition.status).toBe('OPEN');

    await project({
      eventId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
      schemaVersion: 1,
      eventType: 'banking.payment.hold-placed.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 2,
      payerId: PAYER_ID,
      payerSeq: '2',
      occurredAtUs: '2026-11-16T03:00:10.000001Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        obligationId: OBLIGATION_ID,
        amountVnd: '1200000',
        status: 'AWAITING_UNIVERSITY',
        acceptUntil: '2026-11-16T03:15:10.000001Z',
      },
    });
    expect(harness.cases().get(PAYMENT_ID)?.tuition.status).toBe('CONFIRMING');

    await project({
      eventId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3',
      schemaVersion: 1,
      eventType: 'banking.payment.captured.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 3,
      payerId: PAYER_ID,
      payerSeq: '3',
      occurredAtUs: '2026-11-16T03:00:20.000001Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID,
        mssv: '522H0001',
        amountVnd: '1200000',
        recipientEmail: 'payer@example.test',
        journalId: JOURNAL_ID,
        completedAt: '2026-11-16T03:00:20.000001Z',
      },
    });
    expect(harness.cases().get(PAYMENT_ID)?.tuition.status).toBe('PAID');
    expect(harness.cases().get(PAYMENT_ID)?.status).toBe('SUCCEEDED');
  });

  it('preserves obligationId, amountVndText, and microsecond completedAt sortAtIso when failed.v1 arrives before initiated.v1', async () => {
    const harness = createInMemoryMongoRead();
    const repo = new MongoPaymentProjectionRepository(harness.mongoRead);
    const project = (event: BankingDomainEvent) =>
      repo.applyEvent(event, buildProjectedTimelineStep(event));

    await project({
      eventId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
      schemaVersion: 1,
      eventType: 'banking.payment.failed.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 3,
      payerId: PAYER_ID,
      payerSeq: '2',
      occurredAtUs: '2026-11-16T04:00:10.654321Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        obligationId: OBLIGATION_ID,
        amountVnd: '800000',
        status: 'FAILED',
        failureCode: 'INSUFFICIENT_FUNDS',
        releasedHold: false,
        completedAt: '2026-11-16T04:00:10.654321Z',
      },
    });

    await project({
      eventId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
      schemaVersion: 1,
      eventType: 'banking.payment.initiated.v1',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T04:00:00.111111Z',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: OBLIGATION_ID,
        obligationVersion: 'v1',
        mssv: '522H0001',
        amountVnd: '800000',
        recipientEmail: 'payer@example.test',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T04:05:00.111111Z',
        createdAt: '2026-11-16T04:00:00.111111Z',
      },
    });

    const doc = harness.cases().get(PAYMENT_ID);
    expect(doc?.status).toBe('FAILED');
    expect(doc?.failureCode).toBe('INSUFFICIENT_FUNDS');
    expect(doc?.obligationId).toBe(OBLIGATION_ID);
    expect(doc?.amountVndText).toBe('800000');
    expect(doc?.sortAtIso).toBe('2026-11-16T04:00:10.654321Z');
    expect(doc?.postedAtIso).toBeNull();
  });
});
