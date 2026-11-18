import type { Pool, PoolClient } from 'pg';
import type { PaymentOperationsRepositoryPort } from '../../application/ports/payment.ports';

export class PostgresPaymentOperationsRepository implements PaymentOperationsRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async findOperation(
    payerId: string,
    operation: string,
    key: string,
    client?: PoolClient,
  ): Promise<{ fingerprint: Buffer; response: unknown } | null> {
    const db = client ?? this.pool;
    const res = await db.query<{ fingerprint: Buffer; response: unknown }>(
      `SELECT fingerprint, response
       FROM payment_operations
       WHERE payer_id = $1 AND operation = $2 AND key = $3`,
      [payerId, operation, key],
    );
    if (res.rows.length === 0) return null;
    return {
      fingerprint: Buffer.from(res.rows[0].fingerprint),
      response: res.rows[0].response,
    };
  }

  async saveOperation(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    response: unknown,
    client: PoolClient,
  ): Promise<void> {
    await client.query(
      `INSERT INTO payment_operations (payer_id, operation, key, fingerprint, response, created_at)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp())
       ON CONFLICT (payer_id, operation, key)
       DO UPDATE SET response = EXCLUDED.response`,
      [payerId, operation, key, fingerprint, JSON.stringify(response)],
    );
  }
}
