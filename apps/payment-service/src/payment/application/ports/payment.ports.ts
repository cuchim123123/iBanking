import type {
  CaptureReservationRequest,
  CaptureReservationResponse,
  CreateChallengeRequest,
  CreateChallengeResponse,
  GetJournalResponse,
  GetReservationResponse,
  GetWalletResponse,
  PostCaptureJournalRequest,
  PostCaptureJournalResponse,
  ReleaseReservationRequest,
  ReleaseReservationResponse,
  ReserveFundsRequest,
  ReserveFundsResponse,
  VerifyChallengeRequest,
  VerifyChallengeResponse,
} from '@ibanking/contracts';
import type { PayableTuition, Payment, PaymentSaga, PaymentStatus } from '../../domain';

/**
 * Opaque transaction handle owned by the infrastructure persistence layer.
 * Domain and Application layers must never couple to driver-specific implementations (e.g., pg PoolClient).
 */
export type TransactionHandle = unknown;

export interface PaymentRepositoryPort {
  findById(id: string, tx?: TransactionHandle): Promise<Payment | null>;
  findByIdForUpdate(id: string, tx: TransactionHandle): Promise<Payment | null>;
  findLatestStatusForObligation?(
    obligationId: string,
    payerId: string,
    tx?: TransactionHandle,
  ): Promise<PaymentStatus | null>;
  save(payment: Payment, tx: TransactionHandle): Promise<void>;
  update(payment: Payment, tx: TransactionHandle): Promise<void>;
  countRecentIssuances(
    payerId: string,
    windowSeconds: number,
    tx?: TransactionHandle,
  ): Promise<number>;
  recordOtpIssuance?(
    input: { id: string; paymentId: string; payerId: string; generation: number },
    tx: TransactionHandle,
  ): Promise<void>;
  listRecentIssuanceTimestamps?(
    payerId: string,
    windowSeconds: number,
    tx?: TransactionHandle,
  ): Promise<Array<{ id: string; createdAtMs: number }>>;
}

export interface OtpRateLimiterPort {
  consumeIssuanceQuota(payerId: string, limit: number, windowSeconds: number): Promise<boolean>;
}

export interface ObligationGuardRepositoryPort {
  claim(obligationId: string, paymentId: string, tx: TransactionHandle): Promise<boolean>;
  release(paymentId: string, tx: TransactionHandle): Promise<void>;
  findByObligationId(obligationId: string, tx?: TransactionHandle): Promise<string | null>;
}

export type SagaLane = 'general' | 'university';
export type SagaClaimFilter = SagaLane | 'all';

export interface SagaWakeUpPort {
  notifyRunnable(lane?: SagaLane, sagaId?: string): void;
}

export interface SagaWakeUpListenerPort {
  start(onNotification: (lane: SagaLane | 'all', sagaId?: string) => void): Promise<void>;
  stop(): Promise<void>;
}

export interface PaymentSagaRepositoryPort {
  findById(id: string, tx?: TransactionHandle): Promise<PaymentSaga | null>;
  findByIdForUpdate?(id: string, tx: TransactionHandle): Promise<PaymentSaga | null>;
  save(saga: PaymentSaga, tx: TransactionHandle): Promise<void>;
  update(saga: PaymentSaga, tx: TransactionHandle): Promise<void>;
  claimNextRunnable(
    claimToken: string,
    leaseDurationMs: number,
    tx?: TransactionHandle,
  ): Promise<PaymentSaga | null>;
  claimNextRunnableBatch?(
    claimToken: string,
    leaseDurationMs: number,
    limit: number,
    filter?: SagaClaimFilter,
    tx?: TransactionHandle,
  ): Promise<PaymentSaga[]>;
  tryClaimById?(
    id: string,
    claimToken: string,
    leaseDurationMs: number,
    tx?: TransactionHandle,
  ): Promise<PaymentSaga | null>;
}

export interface PaymentOutboxPort {
  append(
    event: {
      aggregateType: string;
      aggregateId: string;
      aggregateVersion: number;
      payerId: string;
      eventType: string;
      topic: string;
      partitionKey: string;
      correlationId?: string;
      causationId?: string;
      payload: unknown;
    },
    tx: TransactionHandle,
  ): Promise<void>;
}

export interface PaymentUnitOfWorkPort {
  transaction<T>(work: (tx: TransactionHandle) => Promise<T>): Promise<T>;
}

export type BeginOperationResult =
  | { kind: 'ACQUIRED' }
  | { kind: 'CONFLICT' }
  | { kind: 'IN_PROGRESS'; paymentId: string | null }
  | { kind: 'COMPLETED'; response: unknown };

export interface PaymentOperationsRepositoryPort {
  findOperation(
    payerId: string,
    operation: string,
    key: string,
    tx?: TransactionHandle,
  ): Promise<{ fingerprint: Buffer; response: unknown } | null>;
  tryBeginOperation?(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    leaseDurationMs: number,
    tx?: TransactionHandle,
  ): Promise<BeginOperationResult>;
  bindPaymentId?(
    payerId: string,
    operation: string,
    key: string,
    paymentId: string,
    tx: TransactionHandle,
  ): Promise<void>;
  releaseInProgressOperation?(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    tx?: TransactionHandle,
  ): Promise<void>;
  saveOperation(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    response: unknown,
    tx: TransactionHandle,
  ): Promise<void>;
}

export interface ConsumerInboxPort {
  recordIfNew(
    consumerName: string,
    eventId: string,
    eventType: string,
    tx?: TransactionHandle,
  ): Promise<boolean>;
}

export interface UniversityInboxPort {
  recordIfNew(
    eventId: string,
    paymentId: string,
    evidence: unknown,
    tx?: TransactionHandle,
  ): Promise<boolean>;
}

export interface PaymentStatusView {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  failureCode?: string | null;
}

export interface PaymentStatusReadPort {
  findStatus(payerId: string, paymentId: string): Promise<PaymentStatusView | null>;
}

export interface AccountClientPort {
  getWallet(payerId: string): Promise<GetWalletResponse>;
  reserveFunds(req: ReserveFundsRequest): Promise<ReserveFundsResponse>;
  captureReservation(req: CaptureReservationRequest): Promise<CaptureReservationResponse>;
  releaseReservation(req: ReleaseReservationRequest): Promise<ReleaseReservationResponse>;
  getReservation(paymentId: string): Promise<GetReservationResponse>;
}

export interface VerificationClientPort {
  createChallenge(req: CreateChallengeRequest): Promise<CreateChallengeResponse>;
  reissueChallenge?(req: CreateChallengeRequest): Promise<CreateChallengeResponse>;
  verifyChallenge(req: VerifyChallengeRequest): Promise<VerifyChallengeResponse>;
}

export interface LedgerClientPort {
  postCaptureJournal(req: PostCaptureJournalRequest): Promise<PostCaptureJournalResponse>;
  getJournal(paymentId: string): Promise<GetJournalResponse>;
}

export interface UniversityClientPort {
  lookupStudentTuition?(
    studentId: string,
  ): Promise<
    | { kind: 'found'; tuition: unknown }
    | { kind: 'missing'; code: string }
    | { kind: 'unavailable' }
  >;
  lookupObligation(
    obligationId: string,
  ): Promise<
    { kind: 'found'; obligation: PayableTuition } | { kind: 'missing' } | { kind: 'unavailable' }
  >;
  submitPayment(envelope: unknown): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  }>;
  inquirePayment(paymentId: string): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  } | null>;
  closePayment(envelope: { paymentId: string; body: unknown }): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
  }>;
}

export const PAYMENT_REPOSITORY_PORT = Symbol('PAYMENT_REPOSITORY_PORT');
export const OBLIGATION_GUARD_REPOSITORY_PORT = Symbol('OBLIGATION_GUARD_REPOSITORY_PORT');
export const PAYMENT_SAGA_REPOSITORY_PORT = Symbol('PAYMENT_SAGA_REPOSITORY_PORT');
export const PAYMENT_OUTBOX_PORT = Symbol('PAYMENT_OUTBOX_PORT');
export const PAYMENT_OPERATIONS_PORT = Symbol('PAYMENT_OPERATIONS_PORT');
export const PAYMENT_UNIT_OF_WORK_PORT = Symbol('PAYMENT_UNIT_OF_WORK_PORT');
export const CONSUMER_INBOX_PORT = Symbol('CONSUMER_INBOX_PORT');
export const UNIVERSITY_INBOX_PORT = Symbol('UNIVERSITY_INBOX_PORT');
export const PAYMENT_STATUS_READ_PORT = Symbol('PAYMENT_STATUS_READ_PORT');
export const ACCOUNT_CLIENT_PORT = Symbol('ACCOUNT_CLIENT_PORT');
export const VERIFICATION_CLIENT_PORT = Symbol('VERIFICATION_CLIENT_PORT');
export const OTP_RATE_LIMITER_PORT = Symbol('OTP_RATE_LIMITER_PORT');
export const LEDGER_CLIENT_PORT = Symbol('LEDGER_CLIENT_PORT');
export const UNIVERSITY_CLIENT_PORT = Symbol('UNIVERSITY_CLIENT_PORT');
export const SAGA_WAKEUP_PORT = Symbol('SAGA_WAKEUP_PORT');
export const SAGA_WAKEUP_LISTENER_PORT = Symbol('SAGA_WAKEUP_LISTENER_PORT');
