import { Inject, Injectable, Logger } from '@nestjs/common';
import { bankingDomainEventSchema } from '@ibanking/contracts';
import { terminalSchema } from '@ibanking/contracts/settlement';
import { Long } from 'mongodb';
import {
  PostgresReadModelSnapshot,
  type RebuildAuthoritativeSnapshot,
  type RebuildEmailSnapshot,
} from './postgres-read-model-snapshot';
import { buildProjectedTimelineStep } from '../../application/commands/project-domain-event/timeline-step.mapper';
import {
  MONGO_COLLECTIONS,
  MongoReadService,
  toBsonLong,
  type CustomerSnapshotDocument,
  type PayerProjectionWatermarkDocument,
  type PaymentCaseTimelineEntry,
  type PaymentHistoryCaseDocument,
  type ProcessedEventDocument,
  type ReceiptDeliveryState,
} from './mongo-read.service';

export interface ReadModelRebuildSummary {
  readonly customers: number;
  readonly paymentStatuses: number;
  readonly paymentHistories: number;
  readonly timelineSteps: number;
  readonly watermarks: number;
  readonly processedEvents: number;
}

function mapReceiptDeliveryStatus(
  status: RebuildEmailSnapshot['status'] | undefined,
): ReceiptDeliveryState {
  if (!status || status === 'SKIPPED_EXPIRED') return 'NOT_QUEUED';
  if (status === 'DLQ') return 'FAILED';
  return status;
}

@Injectable()
export class ReadModelRebuilderService {
  private readonly logger = new Logger(ReadModelRebuilderService.name);

  constructor(
    @Inject(PostgresReadModelSnapshot)
    private readonly source: Pick<PostgresReadModelSnapshot, 'load'>,
    private readonly mongoRead: MongoReadService,
  ) {}

  async rebuildFromSnapshot(
    snapshot: RebuildAuthoritativeSnapshot,
  ): Promise<ReadModelRebuildSummary> {
    if (!this.mongoRead.isConfigured()) {
      throw new Error('MONGO_READ_URI is required to rebuild read projections');
    }

    const customerByPayerId = new Map(snapshot.customers.map((c) => [c.customerId, c]));
    const receiptByPaymentId = new Map<string, RebuildEmailSnapshot>();
    const otpByPaymentId = new Map<string, RebuildEmailSnapshot>();

    for (const email of snapshot.emailDeliveries) {
      if (email.kind === 'RECEIPT_EMAIL') {
        receiptByPaymentId.set(email.paymentId, email);
      } else if (email.kind === 'OTP_EMAIL') {
        otpByPaymentId.set(email.paymentId, email);
      }
    }

    const timelineByPayment = new Map<string, PaymentCaseTimelineEntry[]>();
    const initiationNames = new Map<
      string,
      { payerId: string; obligationId: string; studentName: string }
    >();
    const capturedJournals = new Map<
      string,
      { payerId: string; obligationId: string; journalId: string }
    >();
    for (const row of snapshot.outboxEvents) {
      const parsed = bankingDomainEventSchema.safeParse(row.payload);
      if (!parsed.success) continue;
      const event = parsed.data;
      if (event.eventType === 'banking.payment.initiated.v1' && event.payload.studentName) {
        initiationNames.set(event.payload.paymentId, {
          payerId: event.payerId,
          obligationId: event.payload.obligationId,
          studentName: event.payload.studentName,
        });
      }
      if (event.eventType === 'banking.payment.captured.v1') {
        capturedJournals.set(event.payload.paymentId, {
          payerId: event.payerId,
          obligationId: event.payload.obligationId,
          journalId: event.payload.journalId,
        });
      }
      const step = buildProjectedTimelineStep(event);
      if (!step) continue;
      const list = timelineByPayment.get(step.paymentId) ?? [];
      if (!list.some((entry) => entry.eventId === step.eventId)) {
        list.push({
          eventId: step.eventId,
          stepType: step.stepType,
          title: step.title,
          detail: step.detail,
          occurredAtIso: step.occurredAtIso,
          aggregateVersion: step.aggregateVersion,
        });
      }
      timelineByPayment.set(step.paymentId, list);
    }

    let totalTimelineSteps = 0;
    let totalSucceededHistories = 0;

    await this.mongoRead.withTransaction(async (session, db) => {
      const existingWatermarks = await db
        .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
        .find({}, { session })
        .toArray();
      const priorGenerations = new Map(
        existingWatermarks.map((entry) => [entry.payerId, entry.generation]),
      );

      await Promise.all([
        db.collection(MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS).deleteMany({}, { session }),
        db.collection(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES).deleteMany({}, { session }),
        db.collection(MONGO_COLLECTIONS.PAYER_WATERMARKS).deleteMany({}, { session }),
        db.collection(MONGO_COLLECTIONS.PROCESSED_EVENTS).deleteMany({}, { session }),
      ]);

      const now = new Date();
      const customerDocs: CustomerSnapshotDocument[] = snapshot.customers.map((c) => ({
        _id: c.customerId,
        customerId: c.customerId,
        accountId: c.accountId,
        username: c.username,
        fullName: c.fullName,
        email: c.email,
        phone: c.phone,
        lastVersion: c.version,
        updatedAt: now,
      }));
      if (customerDocs.length > 0) {
        await db
          .collection<CustomerSnapshotDocument>(MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS)
          .insertMany(customerDocs, { session });
      }

      const caseDocs: PaymentHistoryCaseDocument[] = snapshot.payments.map((p) => {
        const customer = customerByPayerId.get(p.payerId);
        const otpRow = otpByPaymentId.get(p.paymentId);
        const receiptRow = receiptByPaymentId.get(p.paymentId);
        const steps = (timelineByPayment.get(p.paymentId) ?? []).sort((a, b) =>
          a.occurredAtIso < b.occurredAtIso ? -1 : a.occurredAtIso > b.occurredAtIso ? 1 : 0,
        );
        totalTimelineSteps += steps.length;
        if (p.status === 'SUCCEEDED') {
          totalSucceededHistories += 1;
        }
        const generation = (priorGenerations.get(p.payerId) ?? 0) + 1;
        const receiptState = mapReceiptDeliveryStatus(receiptRow?.status);
        const terminal = terminalSchema.safeParse(p.outcomeEvidence);
        const evidence =
          terminal.success &&
          terminal.data.paymentId === p.paymentId &&
          terminal.data.requestFingerprint === p.requestFingerprint
            ? terminal.data
            : undefined;
        const student = initiationNames.get(p.paymentId);
        const studentName =
          p.studentName ??
          (student?.payerId === p.payerId && student.obligationId === p.obligationId
            ? student.studentName
            : null);
        const capture = capturedJournals.get(p.paymentId);
        const capturedJournal =
          capture?.payerId === p.payerId && capture.obligationId === p.obligationId
            ? capture.journalId
            : null;
        const posted = p.status === 'SUCCEEDED' && p.completedAtIso !== null;

        return {
          _id: p.paymentId,
          paymentId: p.paymentId,
          payerId: p.payerId,
          obligationId: p.obligationId,
          mssv: p.studentId,
          amountVnd: toBsonLong(p.amountVnd),
          amountVndText: p.amountVnd,
          status: p.status,
          failureCode: p.failureCode,
          otpDeliveryStatus:
            otpRow && otpRow.status !== 'SKIPPED_EXPIRED' && otpRow.status !== 'DLQ'
              ? otpRow.status
              : p.otpDeliveryStatus,
          receiptDeliveryStatus: receiptState,
          otpExpiresAt: p.otpExpiresAt,
          createdAt: p.createdAt,
          createdAtIso: p.createdAtIso,
          sortAtIso: p.completedAtIso ?? p.createdAtIso,
          completedAt: p.completedAt,
          completedAtIso: p.completedAtIso,
          postedAt: posted ? p.completedAt : null,
          postedAtIso: posted ? p.completedAtIso : null,
          journalId: posted
            ? (snapshot.journalsByPaymentId.get(p.paymentId) ?? capturedJournal)
            : null,
          payer: {
            customerId: p.payerId,
            fullName: customer?.fullName ?? null,
            email: customer?.email ?? null,
          },
          student: {
            mssv: p.studentId,
            beneficiaryNameAtPayment: studentName,
            currentFullName: null,
            faculty: null,
            enrollmentStatus: null,
            studentVersion: Long.fromInt(0),
          },
          tuition: {
            obligationId: p.obligationId,
            academicTerm: null,
            obligationVersion: p.obligationVersion,
            status:
              evidence?.outcome === 'ACCEPTED'
                ? 'PAID'
                : evidence?.outcome === 'REJECTED'
                  ? 'REJECTED'
                  : evidence?.outcome === 'CLOSED'
                    ? 'CLOSED'
                    : null,
            settlementId: evidence?.outcome === 'ACCEPTED' ? evidence.settlementId : null,
            rejectionCode: evidence && evidence.outcome !== 'ACCEPTED' ? evidence.code : null,
            tuitionVersion: Long.fromInt(0),
          },
          receipt: {
            deliveryStatus: receiptState,
            recipientEmail: customer?.email ?? null,
            lastError: receiptRow?.lastError ?? null,
          },
          timeline: steps,
          _sources: {
            lastPaymentVersion: p.version,
            lastOtpVersion: otpRow ? 1 : 0,
            lastReceiptVersion: receiptRow ? 1 : 0,
            tuitionVersion: Long.fromInt(0),
            studentVersion: Long.fromInt(0),
            projectionGeneration: generation,
          },
        };
      });

      if (caseDocs.length > 0) {
        await db
          .collection<PaymentHistoryCaseDocument>(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES)
          .insertMany(caseDocs, { session });
      }

      const processedDocs: ProcessedEventDocument[] = snapshot.outboxEvents.map((evt) => ({
        _id: evt.eventId,
        eventType: evt.eventType,
        processedAt: now,
      }));
      if (processedDocs.length > 0) {
        await db
          .collection<ProcessedEventDocument>(MONGO_COLLECTIONS.PROCESSED_EVENTS)
          .insertMany(processedDocs, { session });
      }

      const watermarkDocs: PayerProjectionWatermarkDocument[] = snapshot.watermarks.map((wm) => ({
        _id: wm.payerId,
        payerId: wm.payerId,
        maxContiguousSeq: toBsonLong(wm.lastSeq),
        bufferedSeqs: [],
        generation: (priorGenerations.get(wm.payerId) ?? 0) + 1,
        updatedAt: now,
      }));
      if (watermarkDocs.length > 0) {
        await db
          .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
          .insertMany(watermarkDocs, { session });
      }
    });

    const summary: ReadModelRebuildSummary = {
      customers: snapshot.customers.length,
      paymentStatuses: snapshot.payments.length,
      paymentHistories: totalSucceededHistories,
      timelineSteps: totalTimelineSteps,
      watermarks: snapshot.watermarks.length,
      processedEvents: snapshot.outboxEvents.length,
    };

    this.logger.log({ event: 'mongo_read_model_rebuilt', ...summary });
    return summary;
  }

  async rebuild(): Promise<ReadModelRebuildSummary> {
    return this.rebuildFromSnapshot(await this.source.load());
  }
}
