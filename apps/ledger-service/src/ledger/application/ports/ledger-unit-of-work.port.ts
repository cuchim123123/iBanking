import type { JournalRepositoryPort } from './journal.repository.port';
import type { LedgerAccountRepositoryPort } from './ledger-account.repository.port';

export const LEDGER_UOW_PORT = Symbol('LEDGER_UOW_PORT');

export interface LedgerUnitOfWorkRepositories {
  readonly journals: JournalRepositoryPort;
  readonly accounts: LedgerAccountRepositoryPort;
}

export interface LedgerUnitOfWorkPort {
  executeInTransaction<T>(work: (repos: LedgerUnitOfWorkRepositories) => Promise<T>): Promise<T>;
}
