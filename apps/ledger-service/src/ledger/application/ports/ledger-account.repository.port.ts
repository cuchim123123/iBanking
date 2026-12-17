export interface LedgerAccountRepositoryPort {
  findClearingAccountId(code: string): Promise<string | null>;
}
