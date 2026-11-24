import type { Pool, PoolClient } from 'pg';
import type {
  BeginOperationResult,
  PaymentOperationsRepositoryPort,
} from '../../application/ports/payment.ports';

interface OperationRow {
  fingerprint: Buffer;
  status: 'IN_PROGRESS' | 'COMPLETED';
  payment_id: string | null;
  response: unknown;
}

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
       WHERE payer_id = $1 AND operation = $2 AND key = $3
         AND status = 'COMPLETED'`,
      [payerId, operation, key],
    );
    if (res.rows.length === 0) return null;
    return {
      fingerprint: Buffer.from(res.rows[0].fingerprint),
      response: res.rows[0].response,
    };
  }

  async tryBeginOperation(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    leaseDurationMs: number,
    client?: PoolClient,
  ): Promise<BeginOperationResult> {
    const db = client ?? this.pool;

    for (let attempt = 0; attempt < 2; attempt++) {
      const claimRes = await db.query<{ payment_id: string | null }>(
        `INSERT INTO payment_operations (
           payer_id, operation, key, fingerprint, status, payment_id, lease_until, response, created_at
         ) VALUES (
           $1, $2, $3, $4, 'IN_PROGRESS', NULL,
           clock_timestamp() + ($5 || ' milliseconds')::interval,
           NULL, clock_timestamp()
         )
         ON CONFLICT (payer_id, operation, key) DO UPDATE
           SET lease_until = clock_timestamp() + ($5 || ' milliseconds')::interval
           WHERE payment_operations.status = 'IN_PROGRESS'
             AND payment_operations.fingerprint = EXCLUDED.fingerprint
             AND (
               payment_operations.lease_until IS NULL
               OR payment_operations.lease_until < clock_timestamp()
             )
         RETURNING payment_id`,
        [payerId, operation, key, fingerprint, leaseDurationMs.toString()],
      );

      if (claimRes.rows.length > 0) {
        const boundPaymentId = claimRes.rows[0]!.payment_id;
        return boundPaymentId
          ? { kind: 'IN_PROGRESS', paymentId: boundPaymentId }
          : { kind: 'ACQUIRED' };
      }

      const existing = await db.query<OperationRow>(
        `SELECT fingerprint, status, payment_id, response
         FROM payment_operations
         WHERE payer_id = $1 AND operation = $2 AND key = $3`,
        [payerId, operation, key],
      );

      if (existing.rows.length === 0) {
        continue;
      }

      const row = existing.rows[0]!;
      if (!fingerprint.equals(Buffer.from(row.fingerprint))) {
        return { kind: 'CONFLICT' };
      }
      if (row.status === 'COMPLETED' && row.response !== null) {
        return { kind: 'COMPLETED', response: row.response };
      }
      return { kind: 'IN_PROGRESS', paymentId: null };
    }

    return { kind: 'CONFLICT' };
  }

  async bindPaymentId(
    payerId: string,
    operation: string,
    key: string,
    paymentId: string,
    client: PoolClient,
  ): Promise<void> {
    await client.query(
      `UPDATE payment_operations
       SET payment_id = $4
       WHERE payer_id = $1 AND operation = $2 AND key = $3
         AND status = 'IN_PROGRESS' AND payment_id IS NULL`,
      [payerId, operation, key, paymentId],
    );
  }

  async releaseInProgressOperation(
    payerId: string,
    operation: string,
    key: string,
    fingerprint: Buffer,
    client?: PoolClient,
  ): Promise<void> {
    const db = client ?? this.pool;
    // Delete pre-TX1 operations outright; for post-TX1 operations with a bound payment_id,
    // expire the lease immediately so retries resume the same paymentId instead of orphaned duplicates.
    await db.query(
      `DELETE FROM payment_operations
       WHERE payer_id = $1 AND operation = $2 AND key = $3
         AND status = 'IN_PROGRESS' AND fingerprint = $4 AND payment_id IS NULL`,
      [payerId, operation, key, fingerprint],
    );
    await db.query(
      `UPDATE payment_operations
       SET lease_until = clock_timestamp() - interval '1 millisecond'
       WHERE payer_id = $1 AND operation = $2 AND key = $3
         AND status = 'IN_PROGRESS' AND fingerprint = $4 AND payment_id IS NOT NULL`,
      [payerId, operation, key, fingerprint],
    );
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
      `INSERT INTO payment_operations (
         payer_id, operation, key, fingerprint, status, lease_until, response, created_at
       )
       VALUES ($1, $2, $3, $4, 'COMPLETED', NULL, $5, clock_timestamp())
       ON CONFLICT (payer_id, operation, key) DO UPDATE
         SET status = 'COMPLETED',
             lease_until = NULL,
             response = EXCLUDED.response
         WHERE payment_operations.fingerprint = EXCLUDED.fingerprint`,
      [payerId, operation, key, fingerprint, JSON.stringify(response)],
    );
  }
}
