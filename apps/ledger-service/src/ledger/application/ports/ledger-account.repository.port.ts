export const LEDGER_ACCOUNT_REPOSITORY_PORT = Symbol('LEDGER_ACCOUNT_REPOSITORY_PORT');

export interface LedgerAccountRepositoryPort {
  findClearingAccountId(code: string): Promise<string | null>;
}
