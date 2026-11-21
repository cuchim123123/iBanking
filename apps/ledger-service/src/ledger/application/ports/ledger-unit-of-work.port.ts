import type { JournalRepositoryPort } from './journal.repository.port';
import type { LedgerAccountRepositoryPort } from './ledger-account.repository.port';
import type { ConsumerInboxPort } from './consumer-inbox.port';
import type { LedgerOutboxPort } from './ledger-outbox.port';

export const LEDGER_UOW_PORT = Symbol('LEDGER_UOW_PORT');

export interface LedgerUnitOfWorkRepositories {
  readonly journals: JournalRepositoryPort;
  readonly accounts: LedgerAccountRepositoryPort;
  readonly inbox: ConsumerInboxPort;
  readonly outbox: LedgerOutboxPort;
}

export interface LedgerUnitOfWorkPort {
  executeInTransaction<T>(work: (repos: LedgerUnitOfWorkRepositories) => Promise<T>): Promise<T>;
}
