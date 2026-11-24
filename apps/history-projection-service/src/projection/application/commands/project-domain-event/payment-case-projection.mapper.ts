import type {
  ConsolidatedProjectionEvent,
  TuitionCaseStatus,
  TuitionDomainEvent,
} from '@ibanking/contracts';

export type BankingProjectionEvent = Extract<ConsolidatedProjectionEvent, { payerSeq: string }>;
export type CustomerProjectionEvent = Extract<
  BankingProjectionEvent,
  { eventType: 'banking.customer.created.v1' | 'banking.customer.updated.v1' }
>;
export type AccountBalanceProjectionEvent = Extract<
  BankingProjectionEvent,
  {
    eventType:
      | 'banking.customer.balance-updated.v1'
      | 'banking.account.funds-reserved.v1'
      | 'banking.account.funds-captured.v1'
      | 'banking.account.funds-released.v1';
  }
>;
export type PaymentOrEmailProjectionEvent = Exclude<
  BankingProjectionEvent,
  CustomerProjectionEvent | AccountBalanceProjectionEvent
>;

export interface PaymentHistoryCaseState<TLong = unknown> {
  paymentId: string;
  payerId: string;
  obligationId: string;
  mssv: string | null;
  amountVnd: TLong | null;
  amountVndText: string | null;
  status: string;
  failureCode: string | null;
  releasedHold?: boolean;
  otpDeliveryStatus: string;
  receiptDeliveryStatus: string;
  otpExpiresAt: Date | null;
  createdAt: Date | null;
  createdAtIso: string | null;
  sortAtIso: string;
  completedAt: Date | null;
  completedAtIso?: string | null;
  postedAt: Date | null;
  postedAtIso: string | null;
  journalId: string | null;
  payer: {
    customerId: string;
    fullName: string | null;
    email: string | null;
  };
  student: {
    mssv: string | null;
    beneficiaryNameAtPayment: string | null;
    currentFullName: string | null;
    faculty: string | null;
    enrollmentStatus: string | null;
    studentVersion: TLong | null;
  };
  tuition: {
    obligationId: string;
    academicTerm: string | null;
    obligationVersion: string | null;
    status: TuitionCaseStatus | null;
    settlementId: string | null;
    rejectionCode: string | null;
    tuitionVersion: TLong | null;
  };
  receipt: {
    deliveryStatus: string;
    recipientEmail: string | null;
    lastError: string | null;
  };
  _sources: {
    lastPaymentVersion: number;
    lastOtpVersion: number;
    lastReceiptVersion: number;
    tuitionVersion: TLong;
    studentVersion: TLong;
    projectionGeneration: number;
  };
}

export function resolveInitialObligationId(
  event: PaymentOrEmailProjectionEvent,
  existingObligationId?: string,
): string {
  switch (event.eventType) {
    case 'banking.payment.initiated.v1':
    case 'banking.payment.hold-placed.v1':
    case 'banking.payment.university-confirmed.v1':
    case 'banking.payment.failed.v1':
    case 'banking.payment.captured.v1':
      return event.payload.obligationId;
    default:
      return existingObligationId ?? '';
  }
}

export function tuitionStatusFromEvent(event: TuitionDomainEvent): {
  caseStatus: TuitionCaseStatus;
  settlementId: string | null;
  rejectionCode: string | null;
} {
  switch (event.eventType) {
    case 'tuition.obligation.issued.v1':
      return {
        caseStatus: event.payload.status === 'PAID' ? 'PAID' : 'OPEN',
        settlementId: null,
        rejectionCode: null,
      };
    case 'tuition.confirmation.queued.v1':
      return {
        caseStatus: 'CONFIRMING',
        settlementId: null,
        rejectionCode: null,
      };
    case 'tuition.obligation.settled.v1':
      return {
        caseStatus: 'PAID',
        settlementId: event.payload.settlementId,
        rejectionCode: null,
      };
    case 'tuition.confirmation.rejected.v1':
      return {
        caseStatus: 'REJECTED',
        settlementId: null,
        rejectionCode: event.payload.code,
      };
    case 'tuition.confirmation.closed.v1':
      return {
        caseStatus: 'CLOSED',
        settlementId: null,
        rejectionCode: event.payload.code,
      };
  }
}

type PaymentEventByType<K extends PaymentOrEmailProjectionEvent['eventType']> = Extract<
  PaymentOrEmailProjectionEvent,
  { eventType: K }
>;

type PaymentCaseMutator<K extends PaymentOrEmailProjectionEvent['eventType'], TLong> = (
  doc: PaymentHistoryCaseState<TLong>,
  event: PaymentEventByType<K>,
  toLong: (value: string | number | bigint) => TLong,
) => void;

type PaymentCaseMutatorRegistry<TLong> = {
  [K in PaymentOrEmailProjectionEvent['eventType']]: PaymentCaseMutator<K, TLong>;
};

function createMutatorRegistry<TLong>(): PaymentCaseMutatorRegistry<TLong> {
  return {
    'banking.payment.initiated.v1': (doc, event, toLong) => {
      doc.payerId = event.payload.payerId;
      doc.payer.customerId = event.payload.payerId;
      doc.obligationId = event.payload.obligationId;
      doc.tuition.obligationId = event.payload.obligationId;
      doc.tuition.obligationVersion = event.payload.obligationVersion;
      if (doc.tuition.status === null) {
        doc.tuition.status = 'OPEN';
      }
      doc.mssv = doc.mssv ?? event.payload.mssv ?? null;
      doc.student.mssv = doc.student.mssv ?? doc.mssv;
      if (event.payload.studentName) {
        doc.student.beneficiaryNameAtPayment =
          doc.student.beneficiaryNameAtPayment ?? event.payload.studentName;
        doc.student.currentFullName = doc.student.currentFullName ?? event.payload.studentName;
      }
      doc.amountVnd = toLong(event.payload.amountVnd);
      doc.amountVndText = event.payload.amountVnd;
      doc.otpExpiresAt = new Date(event.payload.otpExpiresAt);
      doc.createdAt = new Date(event.payload.createdAt);
      doc.createdAtIso = event.payload.createdAt;
      doc.receipt.recipientEmail = doc.receipt.recipientEmail ?? event.payload.recipientEmail;
      if (doc._sources.lastOtpVersion === 0) {
        doc.otpDeliveryStatus = event.payload.otpDeliveryStatus;
      }
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'PENDING_OTP';
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
    },

    'banking.payment.otp-verified.v1': (doc, event) => {
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'PROCESSING';
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
    },

    'banking.payment.hold-placed.v1': (doc, event, toLong) => {
      doc.obligationId = doc.obligationId || event.payload.obligationId;
      doc.tuition.obligationId = doc.obligationId;
      if (doc.tuition.status === null || doc.tuition.status === 'OPEN') {
        doc.tuition.status = 'CONFIRMING';
      }
      doc.amountVnd = doc.amountVnd ?? toLong(event.payload.amountVnd);
      doc.amountVndText = doc.amountVndText ?? event.payload.amountVnd;
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'AWAITING_UNIVERSITY';
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
    },

    'banking.payment.university-confirmed.v1': (doc, event) => {
      doc.obligationId = doc.obligationId || event.payload.obligationId;
      doc.tuition.obligationId = doc.obligationId;
      doc.tuition.status = 'PAID';
      if (event.payload.settlementId) {
        doc.tuition.settlementId = doc.tuition.settlementId ?? event.payload.settlementId;
      }
      doc.tuition.rejectionCode = null;
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'PROCESSING';
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
    },

    'banking.payment.failed.v1': (doc, event, toLong) => {
      doc.obligationId = doc.obligationId || event.payload.obligationId;
      doc.tuition.obligationId = doc.obligationId;
      doc.amountVnd = doc.amountVnd ?? toLong(event.payload.amountVnd);
      doc.amountVndText = doc.amountVndText ?? event.payload.amountVnd;
      if (doc.tuition.status !== 'PAID') {
        doc.tuition.status = 'REJECTED';
        doc.tuition.rejectionCode = event.payload.failureCode;
      }
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'FAILED';
        doc.failureCode = event.payload.failureCode;
        doc.releasedHold = event.payload.releasedHold;
        doc.completedAt = new Date(event.payload.completedAt);
        doc.completedAtIso = event.payload.completedAt;
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
    },

    'banking.payment.expired.v1': (doc, event) => {
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'EXPIRED';
        doc.completedAt = new Date(event.payload.completedAt);
        doc.completedAtIso = event.payload.completedAt;
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
    },

    'banking.payment.captured.v1': (doc, event, toLong) => {
      doc.payerId = event.payload.payerId;
      doc.payer.customerId = event.payload.payerId;
      doc.obligationId = event.payload.obligationId;
      doc.tuition.obligationId = event.payload.obligationId;
      doc.tuition.status = 'PAID';
      doc.tuition.rejectionCode = null;
      doc.mssv = doc.mssv ?? event.payload.mssv ?? null;
      doc.student.mssv = doc.student.mssv ?? doc.mssv;
      doc.amountVnd = toLong(event.payload.amountVnd);
      doc.amountVndText = event.payload.amountVnd;
      doc.journalId = event.payload.journalId;
      doc.receipt.recipientEmail = doc.receipt.recipientEmail ?? event.payload.recipientEmail;
      if (doc._sources.lastPaymentVersion < event.aggregateVersion) {
        doc.status = 'SUCCEEDED';
        doc.failureCode = null;
        doc.completedAt = new Date(event.payload.completedAt);
        doc.completedAtIso = event.payload.completedAt;
        doc.postedAt = new Date(event.payload.completedAt);
        doc.postedAtIso = event.payload.completedAt;
        doc._sources.lastPaymentVersion = event.aggregateVersion;
      }
      if (doc._sources.lastReceiptVersion === 0) {
        doc.receiptDeliveryStatus = 'QUEUED';
        doc.receipt.deliveryStatus = 'QUEUED';
      }
    },

    'banking.email.otp-requested.v1': (doc, event) => {
      doc.receipt.recipientEmail = doc.receipt.recipientEmail ?? event.payload.recipientEmail;
      const nextExpiresAt = new Date(event.payload.expiresAt);
      if (!doc.otpExpiresAt || nextExpiresAt.getTime() > doc.otpExpiresAt.getTime()) {
        doc.otpExpiresAt = nextExpiresAt;
      }
      const generationBaseVersion = (event.aggregateVersion - 1) * 10;
      if (
        doc._sources.lastOtpVersion === 0 ||
        doc._sources.lastOtpVersion <= generationBaseVersion
      ) {
        doc.otpDeliveryStatus = 'REQUESTED';
        doc._sources.lastOtpVersion = generationBaseVersion;
      }
    },

    'banking.email.receipt-requested.v1': (doc, event) => {
      doc.receipt.recipientEmail = doc.receipt.recipientEmail ?? event.payload.recipientEmail;
      if (doc._sources.lastReceiptVersion === 0) {
        doc.receiptDeliveryStatus = 'QUEUED';
        doc.receipt.deliveryStatus = 'QUEUED';
      }
    },

    'banking.email.delivery-recorded.v1': (doc, event) => {
      if (event.payload.kind === 'OTP_EMAIL') {
        const currentGeneration =
          doc._sources.lastOtpVersion > 0 ? Math.floor((doc._sources.lastOtpVersion - 1) / 10) : 0;
        const incomingGeneration = Math.floor((event.payload.deliveryVersion - 1) / 10);
        if (
          doc._sources.lastOtpVersion < event.payload.deliveryVersion &&
          (incomingGeneration > currentGeneration || doc.otpDeliveryStatus !== 'ACCEPTED_BY_SMTP')
        ) {
          doc.otpDeliveryStatus = event.payload.status;
          doc._sources.lastOtpVersion = event.payload.deliveryVersion;
        }
        return;
      }

      if (
        doc._sources.lastReceiptVersion < event.payload.deliveryVersion &&
        doc.receiptDeliveryStatus !== 'ACCEPTED_BY_SMTP'
      ) {
        doc.receiptDeliveryStatus = event.payload.status;
        doc.receipt.deliveryStatus = event.payload.status;
        doc.receipt.lastError =
          event.payload.status === 'ACCEPTED_BY_SMTP' ? null : (event.payload.errorReason ?? null);
        doc._sources.lastReceiptVersion = event.payload.deliveryVersion;
      }
    },
  };
}

/**
 * Pure registry-driven state mutator applying a Banking payment or email event
 * onto a payment history read-model document (independent of MongoDB BSON types).
 */
export function applyPaymentOrEmailEventToCase<TLong>(
  doc: PaymentHistoryCaseState<TLong>,
  event: PaymentOrEmailProjectionEvent,
  toLong: (value: string | number | bigint) => TLong,
): void {
  const registry = createMutatorRegistry<TLong>();
  const handler = registry[event.eventType] as PaymentCaseMutator<
    PaymentOrEmailProjectionEvent['eventType'],
    TLong
  >;
  handler(doc, event, toLong);
}
