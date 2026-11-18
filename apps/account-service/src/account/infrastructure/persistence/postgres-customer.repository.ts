import type { Pool, PoolClient } from 'pg';
import { Account, Customer, type AccountRole } from '../../domain';
import type { CustomerRepositoryPort } from '../../application/ports/account.ports';

interface CustomerRow {
  id: string;
  username: string;
  password_hash: string;
  full_name: string;
  email: string;
  phone: string;
  created_at: Date;
}

interface CustomerWithAccountRow extends CustomerRow {
  account_id: string;
  account_number: string;
  role: AccountRole;
  currency: string;
  posted_balance_vnd: string;
  reserved_vnd: string;
  account_created_at: Date;
  account_updated_at: Date;
}

export class PostgresCustomerRepository implements CustomerRepositoryPort {
  constructor(private readonly pool: Pool) {}

  private mapRow(row: CustomerRow): Customer {
    return Customer.reconstitute({
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      fullName: row.full_name,
      email: row.email,
      phone: row.phone,
      createdAt: row.created_at,
    });
  }

  async findById(id: string, client?: PoolClient): Promise<Customer | null> {
    const db = client ?? this.pool;
    const res = await db.query<CustomerRow>(
      `SELECT id, username, password_hash, full_name, email, phone, created_at
       FROM customers WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async findByUsername(username: string, client?: PoolClient): Promise<Customer | null> {
    const db = client ?? this.pool;
    const res = await db.query<CustomerRow>(
      `SELECT id, username, password_hash, full_name, email, phone, created_at
       FROM customers WHERE username = $1`,
      [username],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async save(customer: Customer, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO customers (id, username, password_hash, full_name, email, phone, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        customer.id,
        customer.username,
        customer.passwordHash,
        customer.fullName,
        customer.email,
        customer.phone,
        customer.createdAt,
      ],
    );
  }

  async update(customer: Customer, client: PoolClient): Promise<void> {
    await client.query(
      `UPDATE customers
       SET full_name = $2, email = $3, phone = $4
       WHERE id = $1`,
      [customer.id, customer.fullName, customer.email, customer.phone],
    );
  }

  async delete(id: string, client: PoolClient): Promise<boolean> {
    const res = await client.query('DELETE FROM customers WHERE id = $1', [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async deleteAll(client: PoolClient): Promise<number> {
    const res = await client.query('DELETE FROM customers');
    return res.rowCount ?? 0;
  }

  async listAll(): Promise<Array<{ customer: Customer; account: Account }>> {
    const res = await this.pool.query<CustomerWithAccountRow>(
      `SELECT c.id, c.username, c.password_hash, c.full_name, c.email, c.phone, c.created_at,
              a.id AS account_id, a.account_number, a.role, a.currency,
              a.posted_balance_vnd::text, a.reserved_vnd::text,
              a.created_at AS account_created_at, a.updated_at AS account_updated_at
       FROM customers c
       JOIN accounts a ON a.customer_id = c.id
       ORDER BY c.username ASC`,
    );

    return res.rows.map((row) => ({
      customer: Customer.reconstitute({
        id: row.id,
        username: row.username,
        passwordHash: row.password_hash,
        fullName: row.full_name,
        email: row.email,
        phone: row.phone,
        createdAt: row.created_at,
      }),
      account: Account.reconstitute({
        id: row.account_id,
        customerId: row.id,
        accountNumber: row.account_number,
        role: row.role,
        currency: row.currency,
        postedBalanceVnd: row.posted_balance_vnd,
        reservedVnd: row.reserved_vnd,
        createdAt: row.account_created_at,
        updatedAt: row.account_updated_at,
      }),
    }));
  }
}
