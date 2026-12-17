import type { Account, AccountOperation, FundReservation } from '../../domain';
import type {
  AccountOutboxPort,
  AccountReservationLockResult,
  AccountReservationScope,
} from './account.ports';
import type { AccountSagaReply } from '../commands/process-account-saga-command/process-account-saga-command.command';

export interface AccountReservationTransaction {
  lockByAccountAndReservation(
    accountId: string,
    paymentId: string,
  ): Promise<AccountReservationLockResult>;
  lockByReservation(paymentId: string): Promise<AccountReservationScope | null>;
  insertReservation(reservation: FundReservation): Promise<boolean>;
  updateReservation(reservation: FundReservation): Promise<void>;
  updateAccount(account: Account): Promise<void>;
  recordOperation(operation: AccountOperation): Promise<void>;
  appendAccountEvent(event: Parameters<AccountOutboxPort['append']>[0]): Promise<void>;
}

export interface AccountInbox {
  claim(
    commandId: string,
    type: AccountSagaReply['operation'],
    fingerprint: string,
    legacyFingerprint: string,
  ): Promise<
    | { kind: 'NEW' }
    | { kind: 'REPLAY'; reply: AccountSagaReply; legacy: boolean }
    | { kind: 'CONFLICT' }
  >;
  saveAndPublish(commandId: string, reply: AccountSagaReply): Promise<void>;
  publish(reply: AccountSagaReply): Promise<void>;
}

export interface AccountSettlementTransaction extends AccountReservationTransaction {
  readonly inbox: AccountInbox;
}

export const ACCOUNT_SETTLEMENT_UNIT_OF_WORK = Symbol('ACCOUNT_SETTLEMENT_UNIT_OF_WORK');

export interface AccountSettlementUnitOfWork {
  transaction<T>(work: (tx: AccountSettlementTransaction) => Promise<T>): Promise<T>;
}
