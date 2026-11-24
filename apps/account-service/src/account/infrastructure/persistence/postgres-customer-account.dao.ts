import type { Pool } from 'pg';
import type {
  CustomerAccountReadPort,
  CustomerAccountReadSummary,
  WalletReadSummary,
} from '../../application/ports/account.ports';

interface CustomerAccountRow {
  id: string;
  username: string;
  full_name: string;
  email: string;
  phone: string;
  account_id: string;
  account_number?: string;
  posted_balance_vnd: string;
  reserved_vnd: string;
}

/**
 * Dedicated CQRS read DAO returning customer + wallet summaries for Admin UI and wallet
 * reads without loading Customer or Account write aggregates through repository ports.
 */
export class PostgresCustomerAccountDao implements CustomerAccountReadPort {
  constructor(private readonly pool: Pool) {}

  async listAccounts(): Promise<CustomerAccountReadSummary[]> {
    const res = await this.pool.query<CustomerAccountRow>(
      `SELECT c.id, c.username, c.full_name, c.email, c.phone,
              a.id AS account_id, a.posted_balance_vnd::text, a.reserved_vnd::text
       FROM customers c
       JOIN accounts a ON a.customer_id = c.id
       ORDER BY c.username ASC`,
    );

    return res.rows.map((row) => {
      const posted = BigInt(row.posted_balance_vnd);
      const reserved = BigInt(row.reserved_vnd);
      return {
        customerId: row.id,
        accountId: row.account_id,
        username: row.username,
        fullName: row.full_name,
        phone: row.phone,
        email: row.email,
        postedBalanceVnd: posted.toString(),
        reservedVnd: reserved.toString(),
        availableBalanceVnd: (posted - reserved).toString(),
      };
    });
  }

  async findWalletByCustomerId(customerId: string): Promise<WalletReadSummary | null> {
    const res = await this.pool.query<{
      customer_id: string;
      full_name: string;
      email: string;
      account_id: string;
      account_number: string;
      posted_balance_vnd: string;
      reserved_vnd: string;
    }>(
      `SELECT c.id AS customer_id,
              c.full_name,
              c.email,
              a.id AS account_id,
              a.account_number,
              a.posted_balance_vnd::text,
              a.reserved_vnd::text
       FROM customers c
       JOIN accounts a ON a.customer_id = c.id
       WHERE c.id = $1`,
      [customerId],
    );

    if (res.rows.length === 0) return null;
    const row = res.rows[0]!;
    const posted = BigInt(row.posted_balance_vnd);
    const reserved = BigInt(row.reserved_vnd);
    return {
      accountId: row.account_id,
      customerId: row.customer_id,
      accountNumber: row.account_number,
      postedBalanceVnd: posted,
      reservedVnd: reserved,
      availableBalanceVnd: posted - reserved,
      customerEmail: row.email,
      customerFullName: row.full_name,
    };
  }
}
