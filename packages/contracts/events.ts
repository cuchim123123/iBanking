import { z } from 'zod';
import {
  enrollmentStatusSchema,
  studentDomainEventSchema,
  studentFacultySchema,
  studentFullNameSchema,
} from './student';
import { utcMicrosecondIsoSchema } from './timestamps';
import { normalizedUuidSchema, studentIdSchema, tuitionDomainEventSchema } from './tuition';
import { nonNegativeVndAmountSchema, positiveVndAmountSchema } from './vnd-amount';

export { utcMicrosecondIsoSchema } from './timestamps';

export const KAFKA_TOPICS = {
  PAYMENT_EVENTS: 'banking.payment.events.v1',
  CUSTOMER_EVENTS: 'banking.customer.events.v1',
  ACCOUNT_EVENTS: 'banking.account.events.v1',
  VERIFICATION_EVENTS: 'banking.verification.events.v1',
  SETTLEMENT_SIGNALS: 'banking.settlement.signals.v1',
  TUITION_EVENTS: 'tuition.obligation.events.v1',
  STUDENT_EVENTS: 'student.profile.events.v1',
  EMAIL_REQUESTS: 'banking.email.requests.v1',
  EMAIL_RETRY_15S: 'banking.email.retry.15s.v1',
  EMAIL_RETRY_60S: 'banking.email.retry.60s.v1',
  EMAIL_DLQ: 'banking.email.dlq.v1',
  EMAIL_EVENTS: 'banking.email.events.v1',
  PROJECTOR_DLQ: 'banking.projector.dlq.v1',
  SAGA_DLQ: 'banking.saga.dlq.v1',
  ACCOUNT_COMMANDS: 'banking.account.commands.v1',
  ACCOUNT_REPLIES: 'banking.account.replies.v1',
  LEDGER_COMMANDS: 'banking.ledger.commands.v1',
  LEDGER_REPLIES: 'banking.ledger.replies.v1',
} as const;

export const paymentStatusEnum = z.enum([
  'PENDING_OTP',
  'PROCESSING',
  'AWAITING_UNIVERSITY',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
]);

const otpDeliveryStatusEnum = z.enum(['REQUESTED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN']);

export const paymentInitiatedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  accountId: normalizedUuidSchema,
  obligationId: normalizedUuidSchema,
  obligationVersion: z.string().min(1),
  mssv: studentIdSchema.optional(),
  studentName: z.string().min(1).optional(),
  amountVnd: positiveVndAmountSchema,
  recipientEmail: z.email(),
  termsVersion: z.string().min(1),
  otpDeliveryStatus: otpDeliveryStatusEnum,
  status: z.literal('PENDING_OTP'),
  otpExpiresAt: utcMicrosecondIsoSchema,
  createdAt: utcMicrosecondIsoSchema,
});

export const paymentOtpVerifiedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  status: z.literal('PROCESSING'),
  verifiedAt: utcMicrosecondIsoSchema,
});

export const paymentHoldPlacedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  obligationId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  status: z.literal('AWAITING_UNIVERSITY'),
  acceptUntil: utcMicrosecondIsoSchema,
});

export const paymentUniversityConfirmedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  obligationId: normalizedUuidSchema,
  settlementId: z.string().min(1).optional(),
  status: z.literal('PROCESSING'),
  confirmedAt: utcMicrosecondIsoSchema,
});

export const paymentFailedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  obligationId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  status: z.literal('FAILED'),
  failureCode: z.string().min(1),
  releasedHold: z.boolean(),
  completedAt: utcMicrosecondIsoSchema,
});

export const paymentExpiredPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  obligationId: normalizedUuidSchema,
  status: z.literal('EXPIRED'),
  completedAt: utcMicrosecondIsoSchema,
});

export const paymentCapturedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  accountId: normalizedUuidSchema,
  obligationId: normalizedUuidSchema,
  mssv: studentIdSchema.optional(),
  amountVnd: positiveVndAmountSchema,
  recipientEmail: z.email(),
  journalId: normalizedUuidSchema,
  completedAt: utcMicrosecondIsoSchema,
});

export const customerSnapshotPayloadSchema = z.strictObject({
  customerId: normalizedUuidSchema,
  accountId: normalizedUuidSchema,
  username: z.string().min(1),
  fullName: z.string().min(1),
  email: z.email(),
  phone: z.string().min(1),
  postedBalanceVnd: nonNegativeVndAmountSchema,
  updatedAt: utcMicrosecondIsoSchema,
});

export const customerBalanceUpdatedPayloadSchema = z.strictObject({
  customerId: normalizedUuidSchema,
  accountId: normalizedUuidSchema,
  postedBalanceVnd: nonNegativeVndAmountSchema,
  reservedVnd: nonNegativeVndAmountSchema,
  availableBalanceVnd: nonNegativeVndAmountSchema,
});

export const accountFundsReservedPayloadSchema = z.strictObject({
  accountId: normalizedUuidSchema,
  customerId: normalizedUuidSchema,
  paymentId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  resultingPostedVnd: nonNegativeVndAmountSchema.optional(),
  resultingReservedVnd: nonNegativeVndAmountSchema.optional(),
  resultingAvailableVnd: nonNegativeVndAmountSchema,
  expiresAt: z.string().min(1),
});

export const accountFundsCapturedPayloadSchema = z.strictObject({
  accountId: normalizedUuidSchema,
  customerId: normalizedUuidSchema,
  paymentId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  resultingPostedVnd: nonNegativeVndAmountSchema,
  resultingReservedVnd: nonNegativeVndAmountSchema,
  resultingAvailableVnd: nonNegativeVndAmountSchema.optional(),
  capturedAt: z.string().min(1),
});

export const accountFundsReleasedPayloadSchema = z.strictObject({
  accountId: normalizedUuidSchema,
  customerId: normalizedUuidSchema,
  paymentId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  reason: z.string().min(1),
  resultingPostedVnd: nonNegativeVndAmountSchema.optional(),
  resultingReservedVnd: nonNegativeVndAmountSchema.optional(),
  resultingAvailableVnd: nonNegativeVndAmountSchema,
  releasedAt: z.string().min(1),
});

export const otpEmailRequestedPayloadSchema = z.strictObject({
  kind: z.literal('OTP_EMAIL'),
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  recipientEmail: z.email(),
  expiresAt: utcMicrosecondIsoSchema,
  challengeId: normalizedUuidSchema.optional(),
});

export const receiptEmailRequestedPayloadSchema = z.strictObject({
  kind: z.literal('RECEIPT_EMAIL'),
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  recipientEmail: z.email(),
  amountVnd: positiveVndAmountSchema,
  completedAt: utcMicrosecondIsoSchema,
});

export const emailDeliveryRecordedPayloadSchema = z.strictObject({
  kind: z.enum(['OTP_EMAIL', 'RECEIPT_EMAIL']),
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  deliveryVersion: z.number().int().positive(),
  status: z.enum(['ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN']),
  recordedAt: utcMicrosecondIsoSchema,
  errorReason: z.string().min(1).max(256).optional(),
});

const baseEnvelope = {
  eventId: normalizedUuidSchema,
  schemaVersion: z.literal(1),
  aggregateType: z.enum(['Payment', 'CustomerAccount', 'Account', 'EmailJob']),
  aggregateId: normalizedUuidSchema,
  aggregateVersion: z.number().int().positive(),
  payerId: normalizedUuidSchema,
  payerSeq: z.string().regex(/^(?:0|[1-9][0-9]*)$/),
  occurredAtUs: utcMicrosecondIsoSchema,
  correlationId: z.string().min(1).max(128).optional(),
};

const otpEmailRequestedEventSchema = z.strictObject({
  ...baseEnvelope,
  eventType: z.literal('banking.email.otp-requested.v1'),
  payload: otpEmailRequestedPayloadSchema,
});

const receiptEmailRequestedEventSchema = z.strictObject({
  ...baseEnvelope,
  eventType: z.literal('banking.email.receipt-requested.v1'),
  payload: receiptEmailRequestedPayloadSchema,
});

export const bankingDomainEventSchema = z.discriminatedUnion('eventType', [
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.initiated.v1'),
    payload: paymentInitiatedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.otp-verified.v1'),
    payload: paymentOtpVerifiedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.hold-placed.v1'),
    payload: paymentHoldPlacedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.university-confirmed.v1'),
    payload: paymentUniversityConfirmedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.failed.v1'),
    payload: paymentFailedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.expired.v1'),
    payload: paymentExpiredPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.payment.captured.v1'),
    payload: paymentCapturedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.customer.created.v1'),
    payload: customerSnapshotPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.customer.updated.v1'),
    payload: customerSnapshotPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.customer.balance-updated.v1'),
    payload: customerBalanceUpdatedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.account.funds-reserved.v1'),
    payload: accountFundsReservedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.account.funds-captured.v1'),
    payload: accountFundsCapturedPayloadSchema,
  }),
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.account.funds-released.v1'),
    payload: accountFundsReleasedPayloadSchema,
  }),
  otpEmailRequestedEventSchema,
  receiptEmailRequestedEventSchema,
  z.strictObject({
    ...baseEnvelope,
    eventType: z.literal('banking.email.delivery-recorded.v1'),
    payload: emailDeliveryRecordedPayloadSchema,
  }),
]);

export type BankingDomainEvent = z.infer<typeof bankingDomainEventSchema>;
export type BankingEventType = BankingDomainEvent['eventType'];
export type EmailRequestEvent =
  z.infer<typeof otpEmailRequestedEventSchema> | z.infer<typeof receiptEmailRequestedEventSchema>;

export const emailRetryEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  originalEvent: z.discriminatedUnion('eventType', [
    otpEmailRequestedEventSchema,
    receiptEmailRequestedEventSchema,
  ]),
  attempt: z.number().int().min(1),
  deliverAfterEpochMs: z.number().int().nonnegative(),
  lastError: z.string().min(1).max(256).optional(),
});

export type EmailRetryEnvelope = z.infer<typeof emailRetryEnvelopeSchema>;

export const emailDlqEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  failedAtUs: utcMicrosecondIsoSchema,
  sourceTopic: z.string().min(1),
  reason: z.string().min(1).max(512),
  attempts: z.number().int().min(0),
  rawKey: z.string().optional(),
  rawValue: z.string(),
});

export type EmailDlqEnvelope = z.infer<typeof emailDlqEnvelopeSchema>;

export const paymentTimelineStepSchema = z.strictObject({
  stepType: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().min(1),
  occurredAt: utcMicrosecondIsoSchema,
});

export const enrichmentSourceEnum = z.enum(['CONSOLIDATED_MONGO', 'WRITE_DB_FALLBACK']);
export type EnrichmentSource = z.infer<typeof enrichmentSourceEnum>;

export const tuitionCaseStatusEnum = z.enum(['OPEN', 'CONFIRMING', 'PAID', 'REJECTED', 'CLOSED']);
export type TuitionCaseStatus = z.infer<typeof tuitionCaseStatusEnum>;

export const consolidatedHistoryEntrySchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  invoiceId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  postedAt: z.string().min(1),
  mssv: studentIdSchema.nullable().optional(),
  studentName: studentFullNameSchema.nullable().optional(),
  studentCurrentName: studentFullNameSchema.nullable().optional(),
  faculty: studentFacultySchema.nullable().optional(),
  enrollmentStatus: enrollmentStatusSchema.nullable().optional(),
  status: paymentStatusEnum.optional(),
  tuitionStatus: tuitionCaseStatusEnum.nullable().optional(),
  receiptDeliveryStatus: z
    .enum(['NOT_QUEUED', 'QUEUED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN'])
    .nullable()
    .optional(),
  journalId: normalizedUuidSchema.nullable().optional(),
  enrichmentSource: enrichmentSourceEnum.optional(),
});
export type ConsolidatedHistoryEntry = z.infer<typeof consolidatedHistoryEntrySchema>;

export const paymentTimelineResponseSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  invoiceId: normalizedUuidSchema,
  studentId: studentIdSchema.optional(),
  mssv: studentIdSchema.nullable().optional(),
  studentName: studentFullNameSchema.nullable().optional(),
  studentCurrentName: studentFullNameSchema.nullable().optional(),
  faculty: studentFacultySchema.nullable().optional(),
  enrollmentStatus: enrollmentStatusSchema.nullable().optional(),
  tuitionStatus: tuitionCaseStatusEnum.nullable().optional(),
  journalId: normalizedUuidSchema.nullable().optional(),
  enrichmentSource: enrichmentSourceEnum.optional(),
  amountVnd: positiveVndAmountSchema,
  status: paymentStatusEnum,
  deliveryStatus: otpDeliveryStatusEnum,
  receiptStatus: z.enum(['NOT_QUEUED', 'QUEUED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN']),
  steps: z.array(paymentTimelineStepSchema),
});

export type PaymentTimelineResponse = z.infer<typeof paymentTimelineResponseSchema>;

export const settlementSignalEventSchema = z.strictObject({
  signalId: z.uuid(),
  schemaVersion: z.literal(1),
  signalType: z.enum([
    'banking.settlement.revalidate-requested.v1',
    'banking.settlement.resolve-requested.v1',
  ]),
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  occurredAtUs: utcMicrosecondIsoSchema,
});
export type SettlementSignalEvent = z.infer<typeof settlementSignalEventSchema>;

export const consolidatedProjectionEventSchema = z.union([
  bankingDomainEventSchema,
  tuitionDomainEventSchema,
  studentDomainEventSchema,
]);
export type ConsolidatedProjectionEvent = z.infer<typeof consolidatedProjectionEventSchema>;

export const projectorDlqEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  failedAtUs: utcMicrosecondIsoSchema,
  sourceTopic: z.string().min(1),
  partition: z.number().int().min(0),
  offset: z.string().regex(/^[0-9]+$/),
  reason: z.string().min(1),
  rawKey: z.string().optional(),
  rawValue: z.string(),
});

export type ProjectorDlqEnvelope = z.infer<typeof projectorDlqEnvelopeSchema>;

export const verificationOtpVerifiedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  verifyIdempotencyKey: z.string().min(1).optional(),
});
export type VerificationOtpVerifiedPayload = z.infer<typeof verificationOtpVerifiedPayloadSchema>;

export const verificationOtpFailedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerId: normalizedUuidSchema,
  reason: z
    .enum(['OTP_EXPIRED', 'OTP_ATTEMPTS_EXCEEDED', 'EXPIRED', 'LOCKED'])
    .transform((reason) =>
      reason === 'EXPIRED' ? 'OTP_EXPIRED' : reason === 'LOCKED' ? 'OTP_ATTEMPTS_EXCEEDED' : reason,
    ),
});
export type VerificationOtpFailedPayload = z.infer<typeof verificationOtpFailedPayloadSchema>;

export const verificationEventEnvelopeSchema = z.discriminatedUnion('eventType', [
  z.strictObject({
    eventId: normalizedUuidSchema,
    schemaVersion: z.literal(1),
    eventType: z.literal('banking.verification.otp-verified.v1'),
    occurredAtUs: utcMicrosecondIsoSchema,
    payload: verificationOtpVerifiedPayloadSchema,
  }),
  z.strictObject({
    eventId: normalizedUuidSchema,
    schemaVersion: z.literal(1),
    eventType: z.literal('banking.verification.otp-failed.v1'),
    occurredAtUs: utcMicrosecondIsoSchema,
    payload: verificationOtpFailedPayloadSchema,
  }),
]);
export type VerificationEventEnvelope = z.infer<typeof verificationEventEnvelopeSchema>;
