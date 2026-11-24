import type { Pool, PoolClient } from 'pg';
import { Customer } from '../../domain';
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

  async findByIdForUpdate(id: string, client: PoolClient): Promise<Customer | null> {
    const res = await client.query<CustomerRow>(
      `SELECT id, username, password_hash, full_name, email, phone, created_at
       FROM customers WHERE id = $1 FOR UPDATE`,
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

  async save(customer: Customer, client: PoolClient): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      `INSERT INTO customers (id, username, password_hash, full_name, email, phone, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (username) DO NOTHING
       RETURNING id`,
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
    return res.rows.length > 0;
  }

  async update(customer: Customer, client: PoolClient): Promise<void> {
    const res = await client.query(
      `UPDATE customers
       SET full_name = $2, email = $3, phone = $4, updated_at = clock_timestamp(), version = version + 1
       WHERE id = $1`,
      [customer.id, customer.fullName, customer.email, customer.phone],
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new Error(`Customer ${customer.id} not found during update`);
    }
  }

  async delete(id: string, client: PoolClient): Promise<boolean> {
    const res = await client.query('DELETE FROM customers WHERE id = $1', [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async deleteAll(client: PoolClient): Promise<number> {
    const res = await client.query('DELETE FROM customers');
    return res.rowCount ?? 0;
  }
}
