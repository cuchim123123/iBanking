import { Inject, Injectable, Logger } from '@nestjs/common';
import { bankingDomainEventSchema } from '@ibanking/contracts';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime';
import { Long } from 'mongodb';
import { Pool } from 'pg';
import { buildProjectedTimelineStep } from '../../application/commands/project-domain-event/timeline-step.mapper';
import {
  MONGO_COLLECTIONS,
  MongoReadService,
  toBsonLong,
  type CustomerSnapshotDocument,
  type PayerProjectionWatermarkDocument,
  type PaymentCaseStatus,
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

export interface RebuildCustomerSnapshot {
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  version: number;
}

export interface RebuildPaymentSnapshot {
  paymentId: string;
  payerId: string;
  obligationId: string;
  obligationVersion: string;
  studentId: string | null;
  studentName: string | null;
  amountVnd: string;
  status: PaymentCaseStatus;
  failureCode: string | null;
  otpDeliveryStatus: string;
  otpExpiresAt: Date | null;
  createdAt: Date;
  createdAtIso: string;
  completedAt: Date | null;
  completedAtIso: string | null;
  version: number;
}

export interface RebuildWatermarkSnapshot {
  payerId: string;
  lastSeq: string;
}

export interface RebuildOutboxSnapshot {
  eventId: string;
  eventType: string;
  aggregateId: string;
  aggregateVersion: number;
  payload: unknown;
}

export interface RebuildEmailSnapshot {
  kind: 'OTP_EMAIL' | 'RECEIPT_EMAIL';
  paymentId: string;
  status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'SKIPPED_EXPIRED' | 'DLQ';
  lastError: string | null;
}

export interface RebuildAuthoritativeSnapshot {
  customers: RebuildCustomerSnapshot[];
  payments: RebuildPaymentSnapshot[];
  journalsByPaymentId: Map<string, string>;
  emailDeliveries: RebuildEmailSnapshot[];
  watermarks: RebuildWatermarkSnapshot[];
  outboxEvents: RebuildOutboxSnapshot[];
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
    @Inject(SERVICE_CONFIG)
    private readonly config: HistoryProjectionConfig,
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
    for (const row of snapshot.outboxEvents) {
      const parsed = bankingDomainEventSchema.safeParse(row.payload);
      if (!parsed.success) continue;
      const step = buildProjectedTimelineStep(parsed.data);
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
          postedAt: p.completedAt,
          postedAtIso: p.completedAtIso,
          journalId: snapshot.journalsByPaymentId.get(p.paymentId) ?? null,
          payer: {
            customerId: p.payerId,
            fullName: customer?.fullName ?? null,
            email: customer?.email ?? null,
          },
          student: {
            mssv: p.studentId,
            beneficiaryNameAtPayment: p.studentName,
            currentFullName: p.studentName,
            faculty: null,
            enrollmentStatus: null,
            studentVersion: Long.fromInt(0),
          },
          tuition: {
            obligationId: p.obligationId,
            academicTerm: null,
            obligationVersion: p.obligationVersion,
            status:
              p.status === 'SUCCEEDED'
                ? 'PAID'
                : p.status === 'FAILED'
                  ? 'REJECTED'
                  : p.status === 'EXPIRED'
                    ? 'CLOSED'
                    : p.status === 'AWAITING_UNIVERSITY'
                      ? 'CONFIRMING'
                      : 'OPEN',
            settlementId: null,
            rejectionCode: p.failureCode,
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
    if (!this.config.PAYMENT_DATABASE_URL || !this.config.ACCOUNT_DATABASE_URL) {
      throw new Error(
        'PAYMENT_DATABASE_URL and ACCOUNT_DATABASE_URL are required to rebuild from authoritative service DBs',
      );
    }

    const accountPool = new Pool({ connectionString: this.config.ACCOUNT_DATABASE_URL });
    const paymentPool = new Pool({ connectionString: this.config.PAYMENT_DATABASE_URL });
    const ledgerPool = this.config.LEDGER_DATABASE_URL
      ? new Pool({ connectionString: this.config.LEDGER_DATABASE_URL })
      : null;
    const notificationPool = this.config.NOTIFICATION_DATABASE_URL
      ? new Pool({ connectionString: this.config.NOTIFICATION_DATABASE_URL })
      : null;

    try {
      const [customersRes, paymentsRes, watermarksRes, outboxRes] = await Promise.all([
        accountPool.query<RebuildCustomerSnapshot>(
          `SELECT
             c.id::text AS "customerId",
             a.id::text AS "accountId",
             c.username,
             c.full_name AS "fullName",
             c.email,
             c.phone,
             c.version::int AS "version"
           FROM customers c
           JOIN accounts a ON a.customer_id = c.id AND a.role = 'PAYER'`,
        ),
        paymentPool.query<RebuildPaymentSnapshot>(
          `SELECT
             p.id::text AS "paymentId",
             p.payer_id::text AS "payerId",
             p.obligation_id::text AS "obligationId",
             p.obligation_version AS "obligationVersion",
             p.student_id AS "studentId",
             NULL::text AS "studentName",
             p.amount_vnd::text AS "amountVnd",
             p.status,
             p.failure_code AS "failureCode",
             'REQUESTED'::text AS "otpDeliveryStatus",
             p.otp_expires_at AS "otpExpiresAt",
             p.created_at AS "createdAt",
             to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAtIso",
             p.completed_at AS "completedAt",
             to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtIso",
             p.version::int AS "version"
           FROM payments p
           ORDER BY p.created_at ASC, p.id ASC`,
        ),
        paymentPool.query<RebuildWatermarkSnapshot>(
          `SELECT payer_id::text AS "payerId", last_seq::text AS "lastSeq" FROM payer_watermarks`,
        ),
        paymentPool.query<RebuildOutboxSnapshot>(
          `SELECT
             id::text AS "eventId",
             event_type AS "eventType",
             aggregate_id::text AS "aggregateId",
             aggregate_version::int AS "aggregateVersion",
             payload
           FROM payment_outbox_events
           WHERE published_at IS NOT NULL
           ORDER BY occurred_at ASC, id ASC`,
        ),
      ]);

      const journalsByPaymentId = new Map<string, string>();
      if (ledgerPool) {
        const journalRes = await ledgerPool.query<{ paymentId: string; journalId: string }>(
          `SELECT payment_id::text AS "paymentId", id::text AS "journalId"
           FROM journals
           WHERE operation = 'CAPTURE'`,
        );
        for (const row of journalRes.rows) {
          journalsByPaymentId.set(row.paymentId, row.journalId);
        }
      }

      let emailDeliveries: RebuildEmailSnapshot[] = [];
      if (notificationPool) {
        const emailRes = await notificationPool.query<RebuildEmailSnapshot>(
          `SELECT kind, payment_id::text AS "paymentId", status, last_error AS "lastError"
           FROM email_deliveries`,
        );
        emailDeliveries = emailRes.rows;
      }

      return await this.rebuildFromSnapshot({
        customers: customersRes.rows,
        payments: paymentsRes.rows,
        journalsByPaymentId,
        emailDeliveries,
        watermarks: watermarksRes.rows,
        outboxEvents: outboxRes.rows,
      });
    } finally {
      await Promise.all([
        accountPool.end().catch(() => undefined),
        paymentPool.end().catch(() => undefined),
        ledgerPool?.end().catch(() => undefined),
        notificationPool?.end().catch(() => undefined),
      ]);
    }
  }
}
