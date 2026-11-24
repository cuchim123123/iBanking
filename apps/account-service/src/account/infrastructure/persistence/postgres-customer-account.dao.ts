import type { Pool } from 'pg';
import type {
  CustomerAccountReadPort,
  CustomerAccountReadSummary,
} from '../../application/ports/account.ports';

interface CustomerAccountRow {
  id: string;
  username: string;
  full_name: string;
  email: string;
  phone: string;
  account_id: string;
  posted_balance_vnd: string;
  reserved_vnd: string;
}

/**
 * Dedicated CQRS read DAO returning customer + wallet summaries for Admin UI without loading
 * Customer or Account write aggregates through repository ports.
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
}
