import type { JournalRepositoryPort } from './journal.repository.port';
import type { LedgerAccountRepositoryPort } from './ledger-account.repository.port';
import type { LedgerSagaReply } from '../commands/process-ledger-saga-command/process-ledger-saga-command.command';

export const LEDGER_UOW_PORT = Symbol('LEDGER_UOW_PORT');

export interface LedgerSagaInbox {
  claim(
    commandId: string,
    fingerprint: string,
    legacyFingerprint: string,
  ): Promise<
    | { kind: 'NEW' }
    | { kind: 'CONFLICT' }
    | { kind: 'REPLAY'; reply: LedgerSagaReply; legacy: boolean }
  >;
  saveAndPublish(commandId: string, reply: LedgerSagaReply): Promise<void>;
  publish(reply: LedgerSagaReply): Promise<void>;
}

export interface LedgerUnitOfWorkRepositories {
  readonly journals: JournalRepositoryPort;
  readonly accounts: LedgerAccountRepositoryPort;
  readonly inbox: LedgerSagaInbox;
}

export interface LedgerUnitOfWorkPort {
  executeInTransaction<T>(work: (repos: LedgerUnitOfWorkRepositories) => Promise<T>): Promise<T>;
}
