import { Inject, Injectable } from '@nestjs/common';
import type {
  ConsolidatedProjectionEvent,
  StudentDomainEvent,
  TuitionDomainEvent,
} from '@ibanking/contracts';
import { Long, type ClientSession, type Db } from 'mongodb';
import {
  bsonLongToBigInt,
  MONGO_COLLECTIONS,
  MongoReadService,
  toBsonLong,
  type AccountBalanceSnapshotDocument,
  type CustomerSnapshotDocument,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
  type ProcessedEventDocument,
  type StudentSnapshotDocument,
  type TuitionSnapshotDocument,
} from './mongo-read.service';
import type {
  PaymentProjectionStorePort,
  ProjectedTimelineStep,
  ProjectionApplyResult,
} from '../../application/ports/payment-projection-store.port';
import { extractAccountBalanceSnapshot } from '../../application/commands/project-domain-event/account-balance.mapper';
import {
  applyPaymentOrEmailEventToCase,
  resolveInitialObligationId,
  tuitionStatusFromEvent,
} from '../../application/commands/project-domain-event/payment-case-projection.mapper';

type BankingEvent = Extract<ConsolidatedProjectionEvent, { payerSeq: string }>;
type CustomerEvent = Extract<
  BankingEvent,
  { eventType: 'banking.customer.created.v1' | 'banking.customer.updated.v1' }
>;
type AccountOrBalanceEvent = Extract<
  BankingEvent,
  {
    eventType:
      | 'banking.customer.balance-updated.v1'
      | 'banking.account.funds-reserved.v1'
      | 'banking.account.funds-captured.v1'
      | 'banking.account.funds-released.v1';
  }
>;
type PaymentOrEmailEvent = Exclude<BankingEvent, CustomerEvent | AccountOrBalanceEvent>;

function withoutMongoId<T extends { _id: string }>(doc: T): Omit<T, '_id'> {
  const copy: Partial<T> = { ...doc };
  delete copy._id;
  return copy as Omit<T, '_id'>;
}

function createEmptyCaseDocument(
  paymentId: string,
  payerId: string,
  obligationId: string,
): PaymentHistoryCaseDocument {
  return {
    _id: paymentId,
    paymentId,
    payerId,
    obligationId,
    mssv: null,
    amountVnd: null,
    amountVndText: null,
    status: 'PENDING_OTP',
    failureCode: null,
    otpDeliveryStatus: 'REQUESTED',
    receiptDeliveryStatus: 'NOT_QUEUED',
    otpExpiresAt: null,
    createdAt: null,
    createdAtIso: null,
    sortAtIso: '1970-01-01T00:00:00.000000Z',
    completedAt: null,
    completedAtIso: null,
    postedAt: null,
    postedAtIso: null,
    journalId: null,
    payer: {
      customerId: payerId,
      fullName: null,
      email: null,
    },
    student: {
      mssv: null,
      beneficiaryNameAtPayment: null,
      currentFullName: null,
      faculty: null,
      enrollmentStatus: null,
      studentVersion: null,
    },
    tuition: {
      obligationId,
      academicTerm: null,
      obligationVersion: null,
      status: null,
      settlementId: null,
      rejectionCode: null,
      tuitionVersion: null,
    },
    receipt: {
      deliveryStatus: 'NOT_QUEUED',
      recipientEmail: null,
      lastError: null,
    },
    timeline: [],
    _sources: {
      lastPaymentVersion: 0,
      lastOtpVersion: 0,
      lastReceiptVersion: 0,
      tuitionVersion: Long.fromInt(0),
      studentVersion: Long.fromInt(0),
      projectionGeneration: 1,
    },
  };
}

function mergeTimelineStep(
  doc: PaymentHistoryCaseDocument,
  step: ProjectedTimelineStep | null,
): void {
  if (!step || step.paymentId !== doc.paymentId) return;
  const duplicate = doc.timeline.some(
    (entry) =>
      entry.eventId === step.eventId ||
      (entry.stepType === step.stepType && entry.aggregateVersion === step.aggregateVersion),
  );
  if (duplicate) return;

  doc.timeline.push({
    eventId: step.eventId,
    stepType: step.stepType,
    title: step.title,
    detail: step.detail,
    occurredAtIso: step.occurredAtIso,
    aggregateVersion: step.aggregateVersion,
  });

  doc.timeline.sort((a, b) => {
    const timeCmp = a.occurredAtIso.localeCompare(b.occurredAtIso);
    if (timeCmp !== 0) return timeCmp;
    const versionCmp = a.aggregateVersion - b.aggregateVersion;
    if (versionCmp !== 0) return versionCmp;
    return a.eventId.localeCompare(b.eventId);
  });
}

/**
 * MongoDB Replica Set (`rs0`) transactional projector repository.
 * Materializes consolidated cross-context `payment_history_cases` from Banking,
 * Tuition, and Student domain events while maintaining exact per-payer watermarks
 * for CQRS read-your-writes consistency across distributed microservices.
 */
@Injectable()
export class MongoPaymentProjectionRepository implements PaymentProjectionStorePort {
  constructor(@Inject(MongoReadService) private readonly mongoRead: MongoReadService) {}

  async applyEvent(
    event: ConsolidatedProjectionEvent,
    timelineStep: ProjectedTimelineStep | null,
  ): Promise<ProjectionApplyResult> {
    if (!this.mongoRead.isConfigured()) {
      throw new Error('MONGO_READ_URI is required for MongoPaymentProjectionRepository');
    }

    return this.mongoRead.withTransaction(async (session, db) => {
      const processedCol = db.collection<ProcessedEventDocument>(
        MONGO_COLLECTIONS.PROCESSED_EVENTS,
      );

      if ('payerSeq' in event && event.payerSeq) {
        const watermarkCol = db.collection<PayerProjectionWatermarkDocument>(
          MONGO_COLLECTIONS.PAYER_WATERMARKS,
        );
        const alreadyProcessed = await processedCol.findOne({ _id: event.eventId }, { session });
        if (alreadyProcessed) {
          const wm = await watermarkCol.findOne({ _id: event.payerId }, { session });
          return {
            applied: false,
            maxContiguousSeq: wm ? bsonLongToBigInt(wm.maxContiguousSeq) : 0n,
          };
        }

        try {
          await processedCol.insertOne(
            {
              _id: event.eventId,
              eventType: event.eventType,
              processedAt: new Date(),
            },
            { session },
          );
        } catch (err) {
          if ((err as { code?: number })?.code === 11000) {
            const wm = await watermarkCol.findOne({ _id: event.payerId }, { session });
            return {
              applied: false,
              maxContiguousSeq: wm ? bsonLongToBigInt(wm.maxContiguousSeq) : 0n,
            };
          }
          throw err;
        }

        await this.projectBankingEvent(db, session, event as BankingEvent, timelineStep);
        const incomingSeq = BigInt(event.payerSeq);
        if (event.eventType.startsWith('banking.payment.') && incomingSeq > 0n) {
          const maxContiguousSeq = await this.advanceContiguousWatermark(
            db,
            session,
            event.payerId,
            incomingSeq,
          );
          return { applied: true, maxContiguousSeq };
        }
        const wm = await watermarkCol.findOne({ _id: event.payerId }, { session });
        return {
          applied: true,
          maxContiguousSeq: wm ? bsonLongToBigInt(wm.maxContiguousSeq) : 0n,
        };
      }

      const alreadyProcessed = await processedCol.findOne({ _id: event.eventId }, { session });
      if (alreadyProcessed) {
        return { applied: false, maxContiguousSeq: null };
      }

      try {
        await processedCol.insertOne(
          {
            _id: event.eventId,
            eventType: event.eventType,
            processedAt: new Date(),
          },
          { session },
        );
      } catch (err) {
        if ((err as { code?: number })?.code === 11000) {
          return { applied: false, maxContiguousSeq: null };
        }
        throw err;
      }

      if (event.eventType.startsWith('tuition.')) {
        await this.projectTuitionEvent(db, session, event as TuitionDomainEvent);
      } else if (event.eventType.startsWith('student.')) {
        await this.projectStudentEvent(db, session, event as StudentDomainEvent);
      } else {
        await this.projectBankingEvent(db, session, event as unknown as BankingEvent, timelineStep);
      }
      return { applied: true, maxContiguousSeq: null };
    });
  }

  private async projectCustomerEvent(
    db: Db,
    session: ClientSession,
    event: CustomerEvent,
  ): Promise<void> {
    const customerCol = db.collection<CustomerSnapshotDocument>(
      MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS,
    );
    const existing = await customerCol.findOne({ _id: event.payload.customerId }, { session });
    if (!existing || existing.lastVersion < event.aggregateVersion) {
      await customerCol.replaceOne(
        { _id: event.payload.customerId },
        {
          customerId: event.payload.customerId,
          accountId: event.payload.accountId,
          username: event.payload.username,
          fullName: event.payload.fullName,
          email: event.payload.email,
          phone: event.payload.phone,
          lastVersion: event.aggregateVersion,
          updatedAt: new Date(event.payload.updatedAt),
        },
        { upsert: true, session },
      );

      await db
        .collection<PaymentHistoryCaseDocument>(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES)
        .updateMany(
          { payerId: event.payload.customerId },
          {
            $set: {
              'payer.fullName': event.payload.fullName,
              'payer.email': event.payload.email,
            },
          },
          { session },
        );
    }
  }

  private async projectStudentEvent(
    db: Db,
    session: ClientSession,
    event: StudentDomainEvent,
  ): Promise<void> {
    const studentCol = db.collection<StudentSnapshotDocument>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS);
    const incomingVersion = toBsonLong(event.payload.studentVersion);
    const existing = await studentCol.findOne({ _id: event.payload.mssv }, { session });
    if (
      !existing ||
      bsonLongToBigInt(existing.studentVersion) < BigInt(event.payload.studentVersion)
    ) {
      await studentCol.replaceOne(
        { _id: event.payload.mssv },
        {
          mssv: event.payload.mssv,
          fullName: event.payload.fullName,
          faculty: event.payload.faculty,
          enrollmentStatus: event.payload.enrollmentStatus,
          studentVersion: incomingVersion,
          updatedAt: new Date(event.payload.updatedAt),
        },
        { upsert: true, session },
      );
    }

    const casesCol = db.collection<PaymentHistoryCaseDocument>(
      MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
    );
    const matchingCases = await casesCol
      .find(
        {
          $or: [{ mssv: event.payload.mssv }, { 'student.mssv': event.payload.mssv }],
        },
        { session },
      )
      .toArray();

    const bulkOps = [];
    for (const doc of matchingCases) {
      if (bsonLongToBigInt(doc._sources.studentVersion) >= BigInt(event.payload.studentVersion)) {
        continue;
      }
      const beneficiaryName = doc.student.beneficiaryNameAtPayment ?? event.payload.fullName;
      bulkOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: {
              mssv: doc.mssv ?? event.payload.mssv,
              'student.mssv': doc.student.mssv ?? event.payload.mssv,
              'student.beneficiaryNameAtPayment': beneficiaryName,
              'student.currentFullName': event.payload.fullName,
              'student.faculty': event.payload.faculty,
              'student.enrollmentStatus': event.payload.enrollmentStatus,
              'student.studentVersion': incomingVersion,
              '_sources.studentVersion': incomingVersion,
            },
          },
        },
      });
    }
    if (bulkOps.length > 0) {
      await casesCol.bulkWrite(bulkOps, { ordered: false, session });
    }
  }

  private async projectTuitionEvent(
    db: Db,
    session: ClientSession,
    event: TuitionDomainEvent,
  ): Promise<void> {
    const tuitionCol = db.collection<TuitionSnapshotDocument>(MONGO_COLLECTIONS.TUITION_SNAPSHOTS);
    const studentCol = db.collection<StudentSnapshotDocument>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS);
    const casesCol = db.collection<PaymentHistoryCaseDocument>(
      MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
    );

    const obligationId = event.payload.obligationId;
    const incomingVerBigInt = BigInt(event.payload.tuitionVersion);
    const incomingVerLong = toBsonLong(incomingVerBigInt);
    const { caseStatus, settlementId, rejectionCode } = tuitionStatusFromEvent(event);

    const existingSnap = await tuitionCol.findOne({ _id: obligationId }, { session });
    if (!existingSnap || bsonLongToBigInt(existingSnap.tuitionVersion) < incomingVerBigInt) {
      const mssv = event.payload.mssv ?? existingSnap?.mssv ?? null;
      const academicTerm = existingSnap?.academicTerm ?? null;
      const amountVndText =
        event.eventType === 'tuition.obligation.issued.v1' ||
        event.eventType === 'tuition.obligation.settled.v1'
          ? event.payload.amountVnd
          : (existingSnap?.amountVndText ?? null);
      const version =
        event.eventType === 'tuition.obligation.issued.v1'
          ? event.payload.version
          : (existingSnap?.version ?? null);
      const obligationStatus =
        event.eventType === 'tuition.obligation.issued.v1'
          ? event.payload.status
          : event.eventType === 'tuition.obligation.settled.v1'
            ? 'PAID'
            : (existingSnap?.obligationStatus ?? null);
      const paymentId =
        event.eventType === 'tuition.obligation.issued.v1'
          ? (existingSnap?.paymentId ?? null)
          : event.payload.paymentId;

      const updatedAtRaw =
        event.eventType === 'tuition.obligation.issued.v1'
          ? event.payload.updatedAt
          : event.eventType === 'tuition.confirmation.queued.v1'
            ? event.occurredAtUs
            : event.eventType === 'tuition.obligation.settled.v1'
              ? event.payload.settledAt
              : event.payload.recordedAt;

      await tuitionCol.replaceOne(
        { _id: obligationId },
        {
          obligationId,
          mssv,
          academicTerm,
          amountVnd: amountVndText ? toBsonLong(amountVndText) : null,
          amountVndText,
          version,
          obligationStatus,
          caseStatus,
          settlementId: settlementId ?? existingSnap?.settlementId ?? null,
          paymentId,
          rejectionCode,
          tuitionVersion: incomingVerLong,
          updatedAt: new Date(updatedAtRaw),
        },
        { upsert: true, session },
      );
    }

    const filter =
      event.eventType === 'tuition.obligation.issued.v1'
        ? { obligationId }
        : { _id: event.payload.paymentId };
    const matchedCases = await casesCol.find(filter, { session }).toArray();
    const eventMssv = event.payload.mssv ?? existingSnap?.mssv ?? null;
    const studentSnap = eventMssv
      ? await studentCol.findOne({ _id: eventMssv }, { session })
      : null;

    const bulkOps = [];
    for (const doc of matchedCases) {
      if (bsonLongToBigInt(doc._sources.tuitionVersion) >= incomingVerBigInt) {
        continue;
      }

      const nextMssv = doc.mssv ?? eventMssv;
      const updateSet: Record<string, unknown> = {
        mssv: nextMssv,
        'student.mssv': doc.student.mssv ?? nextMssv,
        'tuition.status': caseStatus,
        'tuition.tuitionVersion': incomingVerLong,
        '_sources.tuitionVersion': incomingVerLong,
      };
      if (settlementId) {
        updateSet['tuition.settlementId'] = settlementId;
      }
      updateSet['tuition.rejectionCode'] = rejectionCode;
      if (event.eventType === 'tuition.obligation.issued.v1') {
        updateSet['tuition.obligationVersion'] = event.payload.version;
      }
      if (studentSnap) {
        if (!doc.student.beneficiaryNameAtPayment) {
          updateSet['student.beneficiaryNameAtPayment'] = studentSnap.fullName;
        }
        if (
          bsonLongToBigInt(doc._sources.studentVersion) <
          bsonLongToBigInt(studentSnap.studentVersion)
        ) {
          updateSet['student.currentFullName'] = studentSnap.fullName;
          updateSet['student.faculty'] = studentSnap.faculty;
          updateSet['student.enrollmentStatus'] = studentSnap.enrollmentStatus;
          updateSet['student.studentVersion'] = studentSnap.studentVersion;
          updateSet['_sources.studentVersion'] = studentSnap.studentVersion;
        }
      }

      bulkOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: updateSet },
        },
      });
    }
    if (bulkOps.length > 0) {
      await casesCol.bulkWrite(bulkOps, { ordered: false, session });
    }
  }

  private async projectBankingEvent(
    db: Db,
    session: ClientSession,
    rawEvent: BankingEvent,
    timelineStep: ProjectedTimelineStep | null,
  ): Promise<void> {
    if (
      rawEvent.eventType === 'banking.customer.created.v1' ||
      rawEvent.eventType === 'banking.customer.updated.v1'
    ) {
      await this.projectCustomerEvent(db, session, rawEvent);
      if (rawEvent.eventType === 'banking.customer.created.v1') {
        await this.projectBalanceSnapshot(db, session, rawEvent, true);
      }
      return;
    }
    if (
      rawEvent.eventType === 'banking.customer.balance-updated.v1' ||
      rawEvent.eventType === 'banking.account.funds-reserved.v1' ||
      rawEvent.eventType === 'banking.account.funds-captured.v1' ||
      rawEvent.eventType === 'banking.account.funds-released.v1'
    ) {
      await this.projectBalanceSnapshot(db, session, rawEvent, false);
      return;
    }
    const event: PaymentOrEmailEvent = rawEvent;

    const paymentId = event.payload.paymentId;
    const casesCol = db.collection<PaymentHistoryCaseDocument>(
      MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
    );
    const existing = await casesCol.findOne({ _id: paymentId }, { session });

    const initialObligationId = resolveInitialObligationId(event, existing?.obligationId);

    const doc: PaymentHistoryCaseDocument = existing
      ? structuredCloneCase(existing)
      : createEmptyCaseDocument(paymentId, event.payerId, initialObligationId);

    applyPaymentOrEmailEventToCase(doc, event, toBsonLong);

    await this.enrichFromSnapshots(db, session, doc);
    doc.sortAtIso = doc.postedAtIso ?? doc.completedAtIso ?? doc.createdAtIso ?? event.occurredAtUs;
    mergeTimelineStep(doc, timelineStep);
    await casesCol.replaceOne({ _id: paymentId }, withoutMongoId(doc), { upsert: true, session });
  }

  private async enrichFromSnapshots(
    db: Db,
    session: ClientSession,
    doc: PaymentHistoryCaseDocument,
  ): Promise<void> {
    if (!doc.payer.fullName) {
      const customerSnap = await db
        .collection<CustomerSnapshotDocument>(MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS)
        .findOne({ _id: doc.payerId }, { session });
      if (customerSnap) {
        doc.payer.fullName = customerSnap.fullName;
        doc.payer.email = customerSnap.email;
      }
    }

    if (
      doc.obligationId &&
      doc.tuition.status !== 'PAID' &&
      bsonLongToBigInt(doc._sources.tuitionVersion) === 0n
    ) {
      const tuitionSnap = await db
        .collection<TuitionSnapshotDocument>(MONGO_COLLECTIONS.TUITION_SNAPSHOTS)
        .findOne({ _id: doc.obligationId }, { session });
      if (tuitionSnap) {
        doc.mssv = doc.mssv ?? tuitionSnap.mssv;
        doc.student.mssv = doc.student.mssv ?? tuitionSnap.mssv;
        if (
          bsonLongToBigInt(doc._sources.tuitionVersion) <
          bsonLongToBigInt(tuitionSnap.tuitionVersion)
        ) {
          doc.tuition.academicTerm = doc.tuition.academicTerm ?? tuitionSnap.academicTerm;
          doc.tuition.obligationVersion = doc.tuition.obligationVersion ?? tuitionSnap.version;
          doc.tuition.status = tuitionSnap.caseStatus;
          doc.tuition.settlementId = doc.tuition.settlementId ?? tuitionSnap.settlementId;
          doc.tuition.rejectionCode = tuitionSnap.rejectionCode;
          doc.tuition.tuitionVersion = tuitionSnap.tuitionVersion;
          doc._sources.tuitionVersion = tuitionSnap.tuitionVersion;
        }
      }
    }

    const effectiveMssv = doc.mssv ?? doc.student.mssv;
    if (effectiveMssv && (!doc.student.beneficiaryNameAtPayment || !doc.student.currentFullName)) {
      const studentSnap = await db
        .collection<StudentSnapshotDocument>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS)
        .findOne({ _id: effectiveMssv }, { session });
      if (studentSnap) {
        doc.student.mssv = effectiveMssv;
        doc.student.beneficiaryNameAtPayment =
          doc.student.beneficiaryNameAtPayment ?? studentSnap.fullName;
        if (
          bsonLongToBigInt(doc._sources.studentVersion) <
          bsonLongToBigInt(studentSnap.studentVersion)
        ) {
          doc.student.currentFullName = studentSnap.fullName;
          doc.student.faculty = studentSnap.faculty;
          doc.student.enrollmentStatus = studentSnap.enrollmentStatus;
          doc.student.studentVersion = studentSnap.studentVersion;
          doc._sources.studentVersion = studentSnap.studentVersion;
        }
      }
    }
  }

  private async advanceContiguousWatermark(
    db: Db,
    session: ClientSession,
    payerId: string,
    incomingSeq: bigint,
  ): Promise<bigint> {
    const watermarkCol = db.collection<PayerProjectionWatermarkDocument>(
      MONGO_COLLECTIONS.PAYER_WATERMARKS,
    );
    const existing = await watermarkCol.findOne({ _id: payerId }, { session });
    const currentMax = existing ? bsonLongToBigInt(existing.maxContiguousSeq) : 0n;
    const generation = existing?.generation ?? 1;

    if (incomingSeq <= currentMax) {
      if (!existing) {
        await watermarkCol.replaceOne(
          { _id: payerId },
          {
            payerId,
            maxContiguousSeq: toBsonLong(currentMax),
            bufferedSeqs: [],
            generation,
            updatedAt: new Date(),
          },
          { upsert: true, session },
        );
      }
      return currentMax;
    }

    const bufferedSet = new Set<bigint>((existing?.bufferedSeqs ?? []).map(bsonLongToBigInt));
    bufferedSet.add(incomingSeq);

    let nextMax = currentMax;
    while (bufferedSet.has(nextMax + 1n)) {
      nextMax += 1n;
      bufferedSet.delete(nextMax);
    }

    const remainingBuffered = [...bufferedSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    await watermarkCol.replaceOne(
      { _id: payerId },
      {
        payerId,
        maxContiguousSeq: toBsonLong(nextMax),
        bufferedSeqs: remainingBuffered.map(toBsonLong),
        generation,
        updatedAt: new Date(),
      },
      { upsert: true, session },
    );

    return nextMax;
  }

  private async projectBalanceSnapshot(
    db: Db,
    session: ClientSession,
    rawEvent: BankingEvent,
    includeCustomerCreated: boolean,
  ): Promise<void> {
    const extracted = extractAccountBalanceSnapshot(
      rawEvent as unknown as Record<string, unknown>,
      { includeCustomerCreated },
    );
    if (!extracted) {
      return;
    }

    const col = db.collection<AccountBalanceSnapshotDocument>(
      MONGO_COLLECTIONS.ACCOUNT_BALANCE_SNAPSHOTS,
    );
    const existing = await col.findOne({ _id: extracted.customerId }, { session });
    const incomingSeq = BigInt(extracted.balanceSeq);
    const existingSeq = existing ? bsonLongToBigInt(existing.balanceSeq) : -1n;

    if (
      !existing ||
      incomingSeq > existingSeq ||
      (incomingSeq === existingSeq && extracted.updatedAtIso > existing.updatedAtIso)
    ) {
      await col.replaceOne(
        { _id: extracted.customerId },
        {
          customerId: extracted.customerId,
          accountId: extracted.accountId,
          postedBalanceVnd: extracted.postedBalanceVnd,
          reservedVnd: extracted.reservedVnd,
          availableBalanceVnd: extracted.availableBalanceVnd,
          balanceSeq: toBsonLong(incomingSeq),
          updatedAtIso: extracted.updatedAtIso,
          updatedAt: new Date(extracted.updatedAtIso),
        },
        { upsert: true, session },
      );
    }
  }
}

function structuredCloneCase(doc: PaymentHistoryCaseDocument): PaymentHistoryCaseDocument {
  return {
    ...doc,
    payer: { ...doc.payer },
    student: { ...doc.student },
    tuition: { ...doc.tuition },
    receipt: { ...doc.receipt },
    timeline: doc.timeline.map((step) => ({ ...step })),
    _sources: { ...doc._sources },
  };
}
