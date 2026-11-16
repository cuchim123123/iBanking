import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  bankingDomainEventSchema,
  studentProfileSchema,
  type PaymentTimelineResponse,
  type StudentProfile,
  type TuitionCaseStatus,
} from '@ibanking/contracts';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { Long } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  MongoReadService,
  toBsonLong,
  type CustomerSnapshotDocument,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
  type ProcessedEventDocument,
  type ReceiptDeliveryState,
  type StudentSnapshotDocument,
  type TuitionSnapshotDocument,
} from '../database/mongo-read.service';
import { formatUtcMicrosecondIso } from '../database/outbox-event.writer';
import { buildProjectedTimelineStep } from '../payments/application/commands/project-domain-event/timeline-step.mapper';
import type { ProjectedTimelineStep } from '../payments/application/ports/external/payment-projection-store.port';

export interface ReadModelRebuildSummary {
  readonly customers: number;
  readonly students: number;
  readonly tuitions: number;
  readonly paymentStatuses: number;
  readonly paymentHistories: number;
  readonly timelineSteps: number;
  readonly watermarks: number;
  readonly processedEvents: number;
}

export interface TuitionRebuildObligation {
  obligationId: string;
  mssv: string;
  amountVnd: string;
  version: string;
  status: 'OPEN' | 'PAID';
  fullName?: string;
}

export interface CrossContextRebuildSources {
  fetchStudents?: () => Promise<StudentProfile[]>;
  fetchObligations?: () => Promise<TuitionRebuildObligation[]>;
}

type SnapshotCustomerRow = {
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  updatedAt: Date;
};

type SnapshotPaymentRow = {
  paymentId: string;
  payerId: string;
  invoiceId: string;
  mssv: string | null;
  amountVnd: string;
  status: 'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
  failureCode: string | null;
  otpDeliveryStatus: 'REQUESTED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';
  otpExpiresAt: Date;
  createdAt: Date;
  createdAtUs: string;
  completedAt: Date | null;
  completedAtUs: string | null;
  journalId: string | null;
  version: number;
};

type SnapshotEmailDeliveryRow = {
  kind: 'OTP_EMAIL' | 'RECEIPT_EMAIL';
  paymentId: string;
  status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'SKIPPED_EXPIRED' | 'DLQ';
  lastError: string | null;
};

type SnapshotOutboxQueuedRow = {
  paymentId: string;
};

type SnapshotOutboxEventRow = {
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  payload: unknown;
};

type SnapshotWatermarkRow = {
  payerId: string;
  lastSeq: string;
};

function mapEmailDeliveryStatus(
  status: SnapshotEmailDeliveryRow['status'] | undefined,
): 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | undefined {
  if (!status || status === 'SKIPPED_EXPIRED') return undefined;
  if (status === 'DLQ') return 'FAILED';
  return status;
}

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deriveTuitionCaseStatus(
  paymentStatus: SnapshotPaymentRow['status'],
  obligationStatus: 'OPEN' | 'PAID' | undefined,
): TuitionCaseStatus | null {
  if (paymentStatus === 'SUCCEEDED' || obligationStatus === 'PAID') return 'PAID';
  if (paymentStatus === 'AWAITING_UNIVERSITY') return 'CONFIRMING';
  if (paymentStatus === 'FAILED') return 'REJECTED';
  if (paymentStatus === 'EXPIRED') return 'CLOSED';
  return obligationStatus ?? 'OPEN';
}

@Injectable()
export class ReadModelRebuilderService {
  private readonly logger = new Logger(ReadModelRebuilderService.name);

  constructor(
    private readonly writeDb: Postgres,
    private readonly mongoRead: MongoReadService,
    @Optional() @Inject(SERVICE_CONFIG) private readonly config?: BankingConfig,
  ) {}

  async rebuild(sources: CrossContextRebuildSources = {}): Promise<ReadModelRebuildSummary> {
    if (!this.mongoRead.isConfigured()) {
      throw new Error('MONGO_READ_URI is required to rebuild read projections');
    }

    const snapshot = await this.writeDb.transaction(async (writeTx) => {
      const customers = (
        await writeTx.query<SnapshotCustomerRow>(
          `SELECT
             c.id::text AS "customerId",
             a.id::text AS "accountId",
             c.username,
             c.full_name AS "fullName",
             c.email,
             c.phone,
             clock_timestamp() AS "updatedAt"
           FROM customers c
           JOIN accounts a ON a.customer_id = c.id AND a.role = 'PAYER'`,
        )
      ).rows;

      const payments = (
        await writeTx.query<SnapshotPaymentRow>(
          `SELECT
             p.id::text AS "paymentId",
             a.customer_id::text AS "payerId",
             p.obligation_id::text AS "invoiceId",
             p.mssv,
             p.amount_vnd::text AS "amountVnd",
             p.status,
             p.failure_code AS "failureCode",
             p.otp_delivery_status AS "otpDeliveryStatus",
             COALESCE(
               (
                 SELECT oc.expires_at
                 FROM otp_challenges oc
                 WHERE oc.payment_id = p.id
                 ORDER BY oc.created_at DESC
                 LIMIT 1
               ),
               p.created_at
             ) AS "otpExpiresAt",
             p.created_at AS "createdAt",
             to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAtUs",
             p.completed_at AS "completedAt",
             to_char(p.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAtUs",
             (
               SELECT j.id::text
               FROM journals j
               WHERE j.payment_id = p.id
                 AND j.operation = 'CAPTURE'
               LIMIT 1
             ) AS "journalId",
             p.version
           FROM payments p
           JOIN accounts a ON a.id = p.account_id
           WHERE a.customer_id IS NOT NULL`,
        )
      ).rows;

      const emailDeliveries = (
        await writeTx.query<SnapshotEmailDeliveryRow>(
          `SELECT
             kind,
             payment_id::text AS "paymentId",
             status,
             last_error AS "lastError"
           FROM email_deliveries`,
        )
      ).rows;

      const queuedReceipts = (
        await writeTx.query<SnapshotOutboxQueuedRow>(
          `SELECT payment_id::text AS "paymentId"
           FROM outbox
           WHERE operation = 'RECEIPT'`,
        )
      ).rows;

      const outboxEvents = (
        await writeTx.query<SnapshotOutboxEventRow>(
          `SELECT
             id::text AS "eventId",
             event_type AS "eventType",
             aggregate_type AS "aggregateType",
             aggregate_id::text AS "aggregateId",
             aggregate_version AS "aggregateVersion",
             payload
           FROM outbox_events
           WHERE payer_seq IS NOT NULL
           ORDER BY payer_seq ASC`,
        )
      ).rows;

      const watermarks = (
        await writeTx.query<SnapshotWatermarkRow>(
          `SELECT
             payer_id::text AS "payerId",
             last_seq::text AS "lastSeq"
           FROM payer_watermarks`,
        )
      ).rows;

      return {
        customers,
        payments,
        emailDeliveries,
        queuedReceipts,
        outboxEvents,
        watermarks,
      };
    }, 'REPEATABLE READ');

    const [remoteStudents, remoteObligations] = await Promise.all([
      this.resolveStudents(sources),
      this.resolveObligations(sources),
    ]);

    const receiptDeliveryMap = new Map<string, PaymentTimelineResponse['receiptStatus']>();
    const receiptErrorMap = new Map<string, string | null>();
    for (const queued of snapshot.queuedReceipts) {
      receiptDeliveryMap.set(queued.paymentId, 'QUEUED');
    }

    const lastCustomerVersion = new Map<string, number>();
    const lastOtpVersion = new Map<string, number>();
    const lastReceiptVersion = new Map<string, number>();
    const recipientEmailMap = new Map<string, string>();
    const mssvFromEventsMap = new Map<string, string>();
    const stepsByPayment = new Map<string, ProjectedTimelineStep[]>();

    for (const row of snapshot.outboxEvents) {
      if (row.aggregateType === 'CustomerAccount') {
        const prev = lastCustomerVersion.get(row.aggregateId) ?? 0;
        if (row.aggregateVersion > prev) {
          lastCustomerVersion.set(row.aggregateId, row.aggregateVersion);
        }
      }

      const parsed = bankingDomainEventSchema.safeParse(row.payload);
      if (!parsed.success) continue;
      const event = parsed.data;

      if (event.eventType === 'banking.payment.initiated.v1') {
        recipientEmailMap.set(event.payload.paymentId, event.payload.recipientEmail);
        if (event.payload.mssv) mssvFromEventsMap.set(event.payload.paymentId, event.payload.mssv);
      } else if (event.eventType === 'banking.payment.captured.v1') {
        recipientEmailMap.set(event.payload.paymentId, event.payload.recipientEmail);
        if (event.payload.mssv) mssvFromEventsMap.set(event.payload.paymentId, event.payload.mssv);
      } else if (event.eventType === 'banking.email.otp-requested.v1') {
        const prev = lastOtpVersion.get(event.payload.paymentId) ?? 0;
        if (event.aggregateVersion > prev) {
          lastOtpVersion.set(event.payload.paymentId, event.aggregateVersion);
        }
        recipientEmailMap.set(event.payload.paymentId, event.payload.recipientEmail);
      } else if (event.eventType === 'banking.email.receipt-requested.v1') {
        const prev = lastReceiptVersion.get(event.payload.paymentId) ?? 0;
        if (event.aggregateVersion > prev) {
          lastReceiptVersion.set(event.payload.paymentId, event.aggregateVersion);
        }
        if (!receiptDeliveryMap.has(event.payload.paymentId)) {
          receiptDeliveryMap.set(event.payload.paymentId, 'QUEUED');
        }
        recipientEmailMap.set(event.payload.paymentId, event.payload.recipientEmail);
      } else if (event.eventType === 'banking.email.delivery-recorded.v1') {
        if (event.payload.kind === 'OTP_EMAIL') {
          const prev = lastOtpVersion.get(event.payload.paymentId) ?? 0;
          if (event.payload.deliveryVersion > prev) {
            lastOtpVersion.set(event.payload.paymentId, event.payload.deliveryVersion);
          }
        } else {
          const prev = lastReceiptVersion.get(event.payload.paymentId) ?? 0;
          if (event.payload.deliveryVersion > prev) {
            lastReceiptVersion.set(event.payload.paymentId, event.payload.deliveryVersion);
          }
          receiptDeliveryMap.set(event.payload.paymentId, event.payload.status);
          receiptErrorMap.set(event.payload.paymentId, event.payload.errorReason ?? null);
        }
      }

      const step = buildProjectedTimelineStep(event);
      if (step) {
        const bucket = stepsByPayment.get(step.paymentId) ?? [];
        bucket.push(step);
        stepsByPayment.set(step.paymentId, bucket);
      }
    }

    for (const delivery of snapshot.emailDeliveries) {
      if (delivery.kind !== 'RECEIPT_EMAIL') continue;
      const mapped = mapEmailDeliveryStatus(delivery.status);
      if (mapped) {
        receiptDeliveryMap.set(delivery.paymentId, mapped);
        if (!receiptErrorMap.has(delivery.paymentId)) {
          receiptErrorMap.set(delivery.paymentId, delivery.lastError);
        }
      }
    }

    const customerById = new Map<string, SnapshotCustomerRow>();
    for (const c of snapshot.customers) {
      customerById.set(c.customerId, c);
    }

    await this.mongoRead.ensureIndexes();

    let totalTimelineSteps = 0;
    let totalSucceededHistories = 0;

    await this.mongoRead
      .withTransaction(async (session, db) => {
        const priorWatermarks = await db
          .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
          .find({}, { session })
          .toArray();
        const priorGenerations = new Map<string, number>(
          priorWatermarks.map((w) => [w.payerId, w.generation]),
        );

        // Preserve historically frozen beneficiary names if already materialized before rebuild,
        // and use prior Mongo student/tuition snapshots as offline fallback if remote APIs weren't supplied.
        const existingCases = await db
          .collection<PaymentHistoryCaseDocument>(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES)
          .find({}, { session })
          .toArray();
        const priorBeneficiaryNames = new Map<string, string>();
        for (const c of existingCases) {
          if (c.student?.beneficiaryNameAtPayment) {
            priorBeneficiaryNames.set(c.paymentId, c.student.beneficiaryNameAtPayment);
          }
        }

        const existingStudents = await db
          .collection<StudentSnapshotDocument>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS)
          .find({}, { session })
          .toArray();
        const existingTuitions = await db
          .collection<TuitionSnapshotDocument>(MONGO_COLLECTIONS.TUITION_SNAPSHOTS)
          .find({}, { session })
          .toArray();

        const studentDocsMap = new Map<string, StudentSnapshotDocument>(
          existingStudents.map((s) => [s.mssv, s]),
        );
        for (const s of remoteStudents) {
          studentDocsMap.set(s.mssv, {
            _id: s.mssv,
            mssv: s.mssv,
            fullName: s.fullName,
            faculty: s.faculty,
            enrollmentStatus: s.enrollmentStatus,
            studentVersion: toBsonLong(s.studentVersion),
            updatedAt: new Date(s.updatedAt),
          });
        }

        const tuitionDocsMap = new Map<string, TuitionSnapshotDocument>(
          existingTuitions.map((t) => [t.obligationId, t]),
        );
        for (const o of remoteObligations) {
          const existingT = tuitionDocsMap.get(o.obligationId);
          tuitionDocsMap.set(o.obligationId, {
            _id: o.obligationId,
            obligationId: o.obligationId,
            mssv: o.mssv,
            academicTerm: existingT?.academicTerm ?? 'DEFAULT',
            amountVnd: toBsonLong(o.amountVnd),
            amountVndText: o.amountVnd,
            version: o.version,
            obligationStatus: o.status,
            caseStatus: o.status === 'PAID' ? 'PAID' : (existingT?.caseStatus ?? 'OPEN'),
            settlementId: existingT?.settlementId ?? null,
            paymentId: existingT?.paymentId ?? null,
            rejectionCode: existingT?.rejectionCode ?? null,
            tuitionVersion: existingT?.tuitionVersion ?? Long.fromInt(1),
            updatedAt: new Date(),
          });
          if (!studentDocsMap.has(o.mssv) && o.fullName) {
            studentDocsMap.set(o.mssv, {
              _id: o.mssv,
              mssv: o.mssv,
              fullName: o.fullName,
              faculty: 'General',
              enrollmentStatus: 'ACTIVE',
              studentVersion: Long.fromInt(1),
              updatedAt: new Date(),
            });
          }
        }

        await Promise.all([
          db.collection(MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS).deleteMany({}, { session }),
          db.collection(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS).deleteMany({}, { session }),
          db.collection(MONGO_COLLECTIONS.TUITION_SNAPSHOTS).deleteMany({}, { session }),
          db.collection(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES).deleteMany({}, { session }),
          db.collection(MONGO_COLLECTIONS.PROCESSED_EVENTS).deleteMany({}, { session }),
          db.collection(MONGO_COLLECTIONS.PAYER_WATERMARKS).deleteMany({}, { session }),
        ]);

        const customerDocs: CustomerSnapshotDocument[] = snapshot.customers.map((c) => ({
          _id: c.customerId,
          customerId: c.customerId,
          accountId: c.accountId,
          username: c.username,
          fullName: c.fullName,
          email: c.email,
          phone: c.phone,
          lastVersion: lastCustomerVersion.get(c.customerId) ?? 1,
          updatedAt: c.updatedAt,
        }));
        if (customerDocs.length > 0) {
          await db
            .collection<CustomerSnapshotDocument>(MONGO_COLLECTIONS.CUSTOMER_SNAPSHOTS)
            .insertMany(customerDocs, { session });
        }

        const studentDocs = [...studentDocsMap.values()];
        if (studentDocs.length > 0) {
          await db
            .collection<StudentSnapshotDocument>(MONGO_COLLECTIONS.STUDENT_SNAPSHOTS)
            .insertMany(studentDocs, { session });
        }

        const tuitionDocs = [...tuitionDocsMap.values()];
        if (tuitionDocs.length > 0) {
          await db
            .collection<TuitionSnapshotDocument>(MONGO_COLLECTIONS.TUITION_SNAPSHOTS)
            .insertMany(tuitionDocs, { session });
        }

        const caseDocs: PaymentHistoryCaseDocument[] = snapshot.payments.map((p) => {
          const customer = customerById.get(p.payerId);
          const tuitionSnap = tuitionDocsMap.get(p.invoiceId);
          const mssv = p.mssv ?? mssvFromEventsMap.get(p.paymentId) ?? tuitionSnap?.mssv ?? null;
          const studentSnap = mssv ? studentDocsMap.get(mssv) : undefined;
          const generation = (priorGenerations.get(p.payerId) ?? 0) + 1;

          const rawReceipt = receiptDeliveryMap.get(p.paymentId);
          const receiptDeliveryStatus: ReceiptDeliveryState =
            p.status === 'SUCCEEDED'
              ? rawReceipt && rawReceipt !== 'NOT_QUEUED'
                ? rawReceipt
                : 'QUEUED'
              : (rawReceipt ?? 'NOT_QUEUED');

          if (p.status === 'SUCCEEDED' && p.completedAtUs !== null) {
            totalSucceededHistories += 1;
          }

          const rawSteps = stepsByPayment.get(p.paymentId) ?? [
            {
              eventId: p.paymentId,
              paymentId: p.paymentId,
              payerId: p.payerId,
              stepType: 'PAYMENT_INITIATED',
              title: 'Payment initiated',
              detail: `OTP challenge issued for ${p.amountVnd} VND`,
              occurredAtIso: formatUtcMicrosecondIso(p.createdAt),
              aggregateVersion: 1,
            },
          ];

          const dedupedSteps: PaymentHistoryCaseDocument['timeline'] = [];
          const seenEventIds = new Set<string>();
          const seenStepVersions = new Set<string>();
          for (const step of rawSteps) {
            const stepKey = `${step.stepType}:${step.aggregateVersion}`;
            if (seenEventIds.has(step.eventId) || seenStepVersions.has(stepKey)) continue;
            seenEventIds.add(step.eventId);
            seenStepVersions.add(stepKey);
            dedupedSteps.push({
              eventId: step.eventId,
              stepType: step.stepType,
              title: step.title,
              detail: step.detail,
              occurredAtIso: step.occurredAtIso,
              aggregateVersion: step.aggregateVersion,
            });
          }
          dedupedSteps.sort(
            (a, b) =>
              compareAscii(a.occurredAtIso, b.occurredAtIso) ||
              a.aggregateVersion - b.aggregateVersion ||
              compareAscii(a.eventId, b.eventId),
          );
          totalTimelineSteps += dedupedSteps.length;

          const currentName = studentSnap?.fullName ?? null;
          const beneficiaryNameAtPayment =
            priorBeneficiaryNames.get(p.paymentId) ?? currentName ?? null;
          const postedAtIso = p.status === 'SUCCEEDED' ? p.completedAtUs : null;

          return {
            _id: p.paymentId,
            paymentId: p.paymentId,
            payerId: p.payerId,
            obligationId: p.invoiceId,
            mssv,
            amountVnd: toBsonLong(p.amountVnd),
            amountVndText: p.amountVnd,
            status: p.status,
            failureCode: p.failureCode,
            otpDeliveryStatus: p.otpDeliveryStatus,
            receiptDeliveryStatus,
            otpExpiresAt: p.otpExpiresAt,
            createdAt: p.createdAt,
            createdAtIso: p.createdAtUs,
            sortAtIso: postedAtIso ?? p.createdAtUs,
            completedAt: p.completedAt,
            postedAt: p.status === 'SUCCEEDED' ? p.completedAt : null,
            postedAtIso,
            journalId: p.journalId,
            payer: {
              customerId: p.payerId,
              fullName: customer?.fullName ?? null,
              email: customer?.email ?? null,
            },
            student: {
              mssv,
              beneficiaryNameAtPayment,
              currentFullName: currentName,
              faculty: studentSnap?.faculty ?? null,
              enrollmentStatus: studentSnap?.enrollmentStatus ?? null,
              studentVersion: studentSnap?.studentVersion ?? null,
            },
            tuition: {
              obligationId: p.invoiceId,
              academicTerm: tuitionSnap?.academicTerm ?? 'DEFAULT',
              obligationVersion: tuitionSnap?.version ?? null,
              status: deriveTuitionCaseStatus(p.status, tuitionSnap?.obligationStatus ?? undefined),
              settlementId: tuitionSnap?.settlementId ?? null,
              rejectionCode: tuitionSnap?.rejectionCode ?? null,
              tuitionVersion: tuitionSnap?.tuitionVersion ?? null,
            },
            receipt: {
              deliveryStatus: receiptDeliveryStatus,
              recipientEmail: recipientEmailMap.get(p.paymentId) ?? customer?.email ?? null,
              lastError: receiptErrorMap.get(p.paymentId) ?? null,
            },
            timeline: dedupedSteps,
            _sources: {
              lastPaymentVersion: p.version,
              lastOtpVersion: lastOtpVersion.get(p.paymentId) ?? 0,
              lastReceiptVersion: lastReceiptVersion.get(p.paymentId) ?? 0,
              tuitionVersion: tuitionSnap?.tuitionVersion ?? Long.fromInt(0),
              studentVersion: studentSnap?.studentVersion ?? Long.fromInt(0),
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
          processedAt: new Date(),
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
          updatedAt: new Date(),
        }));
        if (watermarkDocs.length > 0) {
          await db
            .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
            .insertMany(watermarkDocs, { session });
        }

        return {
          studentsCount: studentDocs.length,
          tuitionsCount: tuitionDocs.length,
        };
      })
      .then((counts) => {
        this.logger.log({
          event: 'mongo_read_model_rebuilt',
          customers: snapshot.customers.length,
          students: counts.studentsCount,
          tuitions: counts.tuitionsCount,
          paymentCases: snapshot.payments.length,
        });
        return counts;
      });

    return {
      customers: snapshot.customers.length,
      students: remoteStudents.length,
      tuitions: remoteObligations.length,
      paymentStatuses: snapshot.payments.length,
      paymentHistories: totalSucceededHistories,
      timelineSteps: totalTimelineSteps,
      watermarks: snapshot.watermarks.length,
      processedEvents: snapshot.outboxEvents.length,
    };
  }

  private async resolveStudents(sources: CrossContextRebuildSources): Promise<StudentProfile[]> {
    if (sources.fetchStudents) {
      return sources.fetchStudents();
    }
    if (!this.config?.STUDENT_BASE_URL) {
      return [];
    }
    try {
      const response = await fetch(new URL('/v1/admin/students', this.config.STUDENT_BASE_URL), {
        headers: { Authorization: `Bearer ${this.config.ADMIN_API_TOKEN}` },
        signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn({ event: 'rebuild_student_fetch_failed', status: response.status });
        return [];
      }
      const body = (await response.json()) as { items?: unknown[] };
      return (body.items ?? [])
        .map((item) => studentProfileSchema.safeParse(item))
        .filter((parsed) => parsed.success)
        .map((parsed) => parsed.data);
    } catch (error) {
      this.logger.warn({
        event: 'rebuild_student_fetch_error',
        message: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async resolveObligations(
    sources: CrossContextRebuildSources,
  ): Promise<TuitionRebuildObligation[]> {
    if (sources.fetchObligations) {
      return sources.fetchObligations();
    }
    if (!this.config?.TUITION_BASE_URL) {
      return [];
    }
    try {
      const response = await fetch(new URL('/v1/admin/obligations', this.config.TUITION_BASE_URL), {
        headers: { Authorization: `Bearer ${this.config.ADMIN_API_TOKEN}` },
        signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn({ event: 'rebuild_tuition_fetch_failed', status: response.status });
        return [];
      }
      const body = (await response.json()) as {
        items?: Array<{
          mssv: string;
          fullName?: string;
          obligation: {
            obligationId: string;
            amountVnd: string;
            version: string;
            status: 'OPEN' | 'PAID';
          } | null;
        }>;
      };
      const items: TuitionRebuildObligation[] = [];
      for (const row of body.items ?? []) {
        if (!row.obligation) continue;
        items.push({
          obligationId: row.obligation.obligationId,
          mssv: row.mssv,
          amountVnd: row.obligation.amountVnd,
          version: row.obligation.version,
          status: row.obligation.status,
          ...(row.fullName ? { fullName: row.fullName } : {}),
        });
      }
      return items;
    } catch (error) {
      this.logger.warn({
        event: 'rebuild_tuition_fetch_error',
        message: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
