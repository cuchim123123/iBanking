import type { PoolClient, QueryResultRow } from 'pg';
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
import type { PayableTuition, Payment, PaymentSaga } from '../../domain';

export interface PaymentRepositoryPort {
  findById(id: string, client?: PoolClient): Promise<Payment | null>;
  findByIdForUpdate(id: string, client: PoolClient): Promise<Payment | null>;
  save(payment: Payment, client: PoolClient): Promise<void>;
  update(payment: Payment, client: PoolClient): Promise<void>;
}

export interface ObligationGuardRepositoryPort {
  claim(obligationId: string, paymentId: string, client: PoolClient): Promise<boolean>;
  release(paymentId: string, client: PoolClient): Promise<void>;
  findByObligationId(obligationId: string, client?: PoolClient): Promise<string | null>;
}

export interface PaymentSagaRepositoryPort {
  findById(id: string, client?: PoolClient): Promise<PaymentSaga | null>;
  save(saga: PaymentSaga, client: PoolClient): Promise<void>;
  update(saga: PaymentSaga, client: PoolClient): Promise<void>;
  claimNextRunnable(
    claimToken: string,
    leaseDurationMs: number,
    client: PoolClient,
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
    client: PoolClient,
  ): Promise<void>;
}

export interface PaymentUnitOfWorkPort {
  transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  read<T extends QueryResultRow>(query: string, params?: unknown[]): Promise<T[]>;
}

export interface PaymentOperationsRepositoryPort {
  findOperation(
    payerId: string,
    operation: string,
    key: string,
    client?: PoolClient,
  ): Promise<{ fingerprint: Buffer; response: unknown } | null>;
  saveOperation(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    response: unknown,
    client: PoolClient,
  ): Promise<void>;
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
  verifyChallenge(req: VerifyChallengeRequest): Promise<VerifyChallengeResponse>;
}

export interface LedgerClientPort {
  postCaptureJournal(req: PostCaptureJournalRequest): Promise<PostCaptureJournalResponse>;
  getJournal(paymentId: string): Promise<GetJournalResponse>;
}

export interface UniversityClientPort {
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
export const ACCOUNT_CLIENT_PORT = Symbol('ACCOUNT_CLIENT_PORT');
export const VERIFICATION_CLIENT_PORT = Symbol('VERIFICATION_CLIENT_PORT');
export const LEDGER_CLIENT_PORT = Symbol('LEDGER_CLIENT_PORT');
export const UNIVERSITY_CLIENT_PORT = Symbol('UNIVERSITY_CLIENT_PORT');
