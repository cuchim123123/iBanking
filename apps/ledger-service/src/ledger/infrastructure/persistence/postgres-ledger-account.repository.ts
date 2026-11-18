import type { Pool, PoolClient } from 'pg';
import type { LedgerAccountRepositoryPort } from '../../application/ports/ledger-account.repository.port';

export class PostgresLedgerAccountRepository implements LedgerAccountRepositoryPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async findClearingAccountId(code: string): Promise<string | null> {
    const result = await this.client.query<{ id: string }>(
      `SELECT id FROM ledger_accounts WHERE code = $1`,
      [code],
    );

    if (result.rows.length === 0) {
      return null;
    }

    return result.rows[0].id;
  }
}
