import type { Pool, PoolClient } from 'pg';
import { Account, type AccountRole } from '../../domain';
import type { AccountRepositoryPort } from '../../application/ports/account.ports';

interface AccountRow {
  id: string;
  customer_id: string;
  account_number: string;
  role: AccountRole;
  currency: string;
  posted_balance_vnd: string;
  reserved_vnd: string;
  created_at: Date;
  updated_at: Date;
}

export class PostgresAccountRepository implements AccountRepositoryPort {
  constructor(private readonly pool: Pool) {}

  private mapRow(row: AccountRow): Account {
    return Account.reconstitute({
      id: row.id,
      customerId: row.customer_id,
      accountNumber: row.account_number,
      role: row.role,
      currency: row.currency,
      postedBalanceVnd: row.posted_balance_vnd,
      reservedVnd: row.reserved_vnd,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  async findById(id: string, client?: PoolClient): Promise<Account | null> {
    const db = client ?? this.pool;
    const res = await db.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async findByCustomerId(customerId: string, client?: PoolClient): Promise<Account | null> {
    const db = client ?? this.pool;
    const res = await db.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE customer_id = $1`,
      [customerId],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<Account | null> {
    const res = await client.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async findByCustomerIdForUpdate(customerId: string, client: PoolClient): Promise<Account | null> {
    const res = await client.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE customer_id = $1 FOR UPDATE`,
      [customerId],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async save(account: Account, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO accounts (id, customer_id, account_number, role, currency, posted_balance_vnd, reserved_vnd, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        account.id,
        account.customerId,
        account.accountNumber,
        account.role,
        account.currency,
        account.postedBalanceVnd.toString(),
        account.reservedVnd.toString(),
        account.createdAt,
        account.updatedAt,
      ],
    );
  }

  async update(account: Account, client: PoolClient): Promise<void> {
    await client.query(
      `UPDATE accounts
       SET posted_balance_vnd = $2, reserved_vnd = $3, updated_at = $4
       WHERE id = $1`,
      [
        account.id,
        account.postedBalanceVnd.toString(),
        account.reservedVnd.toString(),
        account.updatedAt,
      ],
    );
  }

  async updatePostedBalance(
    id: string,
    postedBalanceVnd: bigint,
    updatedAt: Date,
    client: PoolClient,
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE accounts
       SET posted_balance_vnd = $2,
           updated_at = $3
       WHERE id = $1
         AND $2::bigint >= reserved_vnd`,
      [id, postedBalanceVnd.toString(), updatedAt],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
