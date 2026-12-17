import type {
  Account,
  AccountOperation,
  Customer,
  FundReservation,
  ReservationStatus,
} from '../../domain';

/**
 * Opaque transaction handle owned by the infrastructure persistence layer.
 * Domain and Application layers must never couple to driver-specific implementations (e.g., pg PoolClient).
 */
export type TransactionHandle = unknown;

export interface AccountReservationScope {
  account: Account;
  reservation: FundReservation;
}

export interface AccountReservationLockResult {
  account: Account | null;
  reservation: FundReservation | null;
}

export interface ReservationReadView {
  reservationId: string;
  accountId: string;
  status: ReservationStatus;
  amountVnd: bigint;
  createdAtIso: string;
  resolvedAtIso: string | null;
  releaseReason: string | null;
}

export interface CustomerAccountReadSummary {
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  phone: string;
  email: string;
  postedBalanceVnd: string;
  reservedVnd: string;
  availableBalanceVnd: string;
}

export interface WalletReadSummary {
  accountId: string;
  customerId: string;
  accountNumber: string;
  postedBalanceVnd: bigint;
  reservedVnd: bigint;
  availableBalanceVnd: bigint;
  customerEmail: string;
  customerFullName: string;
}

export interface AccountRepositoryPort {
  findByCustomerId(customerId: string, tx?: TransactionHandle): Promise<Account | null>;
  findByIdForUpdate(id: string, tx: TransactionHandle): Promise<Account | null>;
  findByCustomerIdForUpdate(customerId: string, tx: TransactionHandle): Promise<Account | null>;
  save(account: Account, tx: TransactionHandle): Promise<void>;
  update(account: Account, tx: TransactionHandle): Promise<void>;
  updatePostedBalance(
    id: string,
    postedBalanceVnd: bigint,
    updatedAt: Date,
    tx: TransactionHandle,
  ): Promise<boolean>;
}

/**
 * Aggregate-root repository contract for Account + child FundReservation coordination.
 * Segregated from basic AccountRepositoryPort per ISP while implemented by the single Account repository.
 */
export interface AccountReservationPort extends AccountRepositoryPort {
  findByIdWithReservationForUpdate(
    accountId: string,
    reservationId: string,
    tx: TransactionHandle,
  ): Promise<AccountReservationLockResult>;
  findByReservationIdForUpdate(
    reservationId: string,
    tx: TransactionHandle,
  ): Promise<AccountReservationScope | null>;
  saveReservation(reservation: FundReservation, tx: TransactionHandle): Promise<boolean>;
  updateReservation(reservation: FundReservation, tx: TransactionHandle): Promise<void>;
}

export interface ReservationReadPort {
  findByPaymentId(paymentId: string): Promise<ReservationReadView | null>;
}

export interface CustomerAccountReadPort {
  listAccounts(): Promise<CustomerAccountReadSummary[]>;
  findWalletByCustomerId(customerId: string): Promise<WalletReadSummary | null>;
}

export interface CustomerRepositoryPort {
  findById(id: string, tx?: TransactionHandle): Promise<Customer | null>;
  findByIdForUpdate(id: string, tx: TransactionHandle): Promise<Customer | null>;
  findByUsername(username: string, tx?: TransactionHandle): Promise<Customer | null>;
  save(customer: Customer, tx: TransactionHandle): Promise<boolean>;
  update(customer: Customer, tx: TransactionHandle): Promise<void>;
  delete(id: string, tx: TransactionHandle): Promise<boolean>;
  deleteAll(tx: TransactionHandle): Promise<number>;
}

export interface AccountOperationRepositoryPort {
  record(operation: AccountOperation, tx: TransactionHandle): Promise<void>;
}

export interface AccountOutboxPort {
  append(
    event: {
      aggregateType: string;
      aggregateId: string;
      eventType: string;
      topic: string;
      partitionKey: string;
      payload: unknown;
    },
    tx: TransactionHandle,
  ): Promise<void>;
}

export interface ConsumerInboxEntry {
  eventType: string;
  payloadHash: string | null;
  identityHash?: string | null;
  replyEnvelope: unknown | null;
}

export interface ConsumerInboxPort {
  recordIfNew(
    consumerName: string,
    eventId: string,
    eventType: string,
    tx?: TransactionHandle,
    payloadHash?: string,
    identityHash?: string,
  ): Promise<boolean>;
  findEntry?(
    consumerName: string,
    eventId: string,
    tx?: TransactionHandle,
  ): Promise<ConsumerInboxEntry | null>;
  saveReplyEnvelope?(
    consumerName: string,
    eventId: string,
    replyEnvelope: unknown,
    tx?: TransactionHandle,
  ): Promise<void>;
}

export interface AccountUnitOfWorkPort {
  transaction<T>(work: (tx?: TransactionHandle) => Promise<T>): Promise<T>;
}

export interface AccessToken {
  accessToken: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
}

export interface AuthenticationPort {
  issueAccessToken(customerId: string, username: string): Promise<AccessToken>;
  verifyAccessToken(token: string): Promise<{ customerId: string; username: string }>;
}

export interface PasswordHasherPort {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, hash: string | undefined): Promise<boolean>;
}

export interface LoginRateLimitRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export interface LoginRateLimiterPort {
  consumeAttempt(
    username: string,
    req?: LoginRateLimitRequest,
    nowMs?: number,
  ): Promise<boolean> | boolean;
  clearAttempts(username: string, req?: LoginRateLimitRequest): Promise<void> | void;
}

export const ACCOUNT_REPOSITORY_PORT = Symbol('ACCOUNT_REPOSITORY_PORT');
export const RESERVATION_READ_PORT = Symbol('RESERVATION_READ_PORT');
export const CUSTOMER_ACCOUNT_READ_PORT = Symbol('CUSTOMER_ACCOUNT_READ_PORT');
export const CUSTOMER_REPOSITORY_PORT = Symbol('CUSTOMER_REPOSITORY_PORT');
export const ACCOUNT_OPERATION_REPOSITORY_PORT = Symbol('ACCOUNT_OPERATION_REPOSITORY_PORT');
export const ACCOUNT_OUTBOX_PORT = Symbol('ACCOUNT_OUTBOX_PORT');
export const ACCOUNT_UNIT_OF_WORK_PORT = Symbol('ACCOUNT_UNIT_OF_WORK_PORT');
export const AUTHENTICATION_PORT = Symbol('AUTHENTICATION_PORT');
export const PASSWORD_HASHER_PORT = Symbol('PASSWORD_HASHER_PORT');
export const LOGIN_RATE_LIMITER_PORT = Symbol('LOGIN_RATE_LIMITER_PORT');
