import type { PoolClient, QueryResultRow } from 'pg';
import type { Account, AccountOperation, Customer, FundReservation } from '../../domain';

export interface AccountRepositoryPort {
  findById(id: string, client?: PoolClient): Promise<Account | null>;
  findByCustomerId(customerId: string, client?: PoolClient): Promise<Account | null>;
  findByIdForUpdate(id: string, client: PoolClient): Promise<Account | null>;
  save(account: Account, client: PoolClient): Promise<void>;
  update(account: Account, client: PoolClient): Promise<void>;
}

export interface CustomerRepositoryPort {
  findById(id: string, client?: PoolClient): Promise<Customer | null>;
  findByUsername(username: string, client?: PoolClient): Promise<Customer | null>;
  save(customer: Customer, client: PoolClient): Promise<void>;
  update(customer: Customer, client: PoolClient): Promise<void>;
  delete(id: string, client: PoolClient): Promise<boolean>;
  deleteAll(client: PoolClient): Promise<number>;
  listAll(): Promise<Array<{ customer: Customer; account: Account }>>;
}

export interface FundReservationRepositoryPort {
  findById(id: string, client?: PoolClient): Promise<FundReservation | null>;
  findByIdForUpdate(id: string, client: PoolClient): Promise<FundReservation | null>;
  save(reservation: FundReservation, client: PoolClient): Promise<void>;
  update(reservation: FundReservation, client: PoolClient): Promise<void>;
}

export interface AccountOperationRepositoryPort {
  record(operation: AccountOperation, client: PoolClient): Promise<void>;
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
    client: PoolClient,
  ): Promise<void>;
}

export interface AccountUnitOfWorkPort {
  transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  read<T extends QueryResultRow>(query: string, params?: unknown[]): Promise<T[]>;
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
export const AUTHENTICATION_PORT = Symbol('AUTHENTICATION_PORT');
export const PASSWORD_HASHER_PORT = Symbol('PASSWORD_HASHER_PORT');
