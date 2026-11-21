import type { Account, AccountOperation, Customer, FundReservation } from '../../domain';

/**
 * Opaque transaction handle owned by the infrastructure persistence layer.
 * Domain and Application layers must never couple to driver-specific implementations (e.g., pg PoolClient).
 */
export type TransactionHandle = unknown;

export interface AccountRepositoryPort {
  findById(id: string, tx?: TransactionHandle): Promise<Account | null>;
  findByCustomerId(customerId: string, tx?: TransactionHandle): Promise<Account | null>;
  findByIdForUpdate(id: string, tx: TransactionHandle): Promise<Account | null>;
  findByCustomerIdForUpdate?(customerId: string, tx: TransactionHandle): Promise<Account | null>;
  save(account: Account, tx: TransactionHandle): Promise<void>;
  update(account: Account, tx: TransactionHandle): Promise<void>;
  updatePostedBalance?(
    id: string,
    postedBalanceVnd: bigint,
    updatedAt: Date,
    tx: TransactionHandle,
  ): Promise<boolean>;
}

export interface CustomerRepositoryPort {
  findById(id: string, tx?: TransactionHandle): Promise<Customer | null>;
  findByUsername(username: string, tx?: TransactionHandle): Promise<Customer | null>;
  save(customer: Customer, tx: TransactionHandle): Promise<void>;
  update(customer: Customer, tx: TransactionHandle): Promise<void>;
  delete(id: string, tx: TransactionHandle): Promise<boolean>;
  deleteAll(tx: TransactionHandle): Promise<number>;
  listAll(): Promise<Array<{ customer: Customer; account: Account }>>;
}

export interface FundReservationRepositoryPort {
  findById(id: string, tx?: TransactionHandle): Promise<FundReservation | null>;
  findByIdForUpdate(id: string, tx: TransactionHandle): Promise<FundReservation | null>;
  save(reservation: FundReservation, tx: TransactionHandle): Promise<void>;
  update(reservation: FundReservation, tx: TransactionHandle): Promise<void>;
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
  payloadHash: string | null;
  replyEnvelope: unknown | null;
}

export interface ConsumerInboxPort {
  recordIfNew(
    consumerName: string,
    eventId: string,
    eventType: string,
    tx?: TransactionHandle,
    payloadHash?: string,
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

export const ACCOUNT_REPOSITORY_PORT = Symbol('ACCOUNT_REPOSITORY_PORT');
export const CUSTOMER_REPOSITORY_PORT = Symbol('CUSTOMER_REPOSITORY_PORT');
export const FUND_RESERVATION_REPOSITORY_PORT = Symbol('FUND_RESERVATION_REPOSITORY_PORT');
export const ACCOUNT_OPERATION_REPOSITORY_PORT = Symbol('ACCOUNT_OPERATION_REPOSITORY_PORT');
export const ACCOUNT_OUTBOX_PORT = Symbol('ACCOUNT_OUTBOX_PORT');
export const ACCOUNT_UNIT_OF_WORK_PORT = Symbol('ACCOUNT_UNIT_OF_WORK_PORT');
export const CONSUMER_INBOX_PORT = Symbol('CONSUMER_INBOX_PORT');
export const AUTHENTICATION_PORT = Symbol('AUTHENTICATION_PORT');
export const PASSWORD_HASHER_PORT = Symbol('PASSWORD_HASHER_PORT');
