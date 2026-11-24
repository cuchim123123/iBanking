import type { Pool, PoolClient } from 'pg';
import type { LedgerAccountRepositoryPort } from '../../application/ports/ledger-account.repository.port';

export class PostgresLedgerAccountRepository implements LedgerAccountRepositoryPort {
  private static readonly clearingAccountCache = new Map<string, string>();

  static clearCache(): void {
    PostgresLedgerAccountRepository.clearingAccountCache.clear();
  }

  constructor(private readonly client: Pool | PoolClient) {}

  async findClearingAccountId(code: string): Promise<string | null> {
    const cached = PostgresLedgerAccountRepository.clearingAccountCache.get(code);
    if (cached) {
      return cached;
    }

    const result = await this.client.query<{ id: string }>(
      `SELECT id FROM ledger_accounts WHERE code = $1`,
      [code],
    );

    if (result.rows.length === 0) {
      return null;
    }

    const id = result.rows[0]!.id;
    PostgresLedgerAccountRepository.clearingAccountCache.set(code, id);
    return id;
  }
}
