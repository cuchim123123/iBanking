import type { Pool, PoolClient } from 'pg';
import type { ObligationGuardRepositoryPort } from '../../application/ports/payment.ports';

export class PostgresObligationGuardRepository implements ObligationGuardRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async claim(obligationId: string, paymentId: string, client: PoolClient): Promise<boolean> {
    const res = await client.query<{ obligation_id: string }>(
      `INSERT INTO obligation_guards (obligation_id, payment_id)
       SELECT $1, $2
       WHERE NOT EXISTS (
         SELECT 1 FROM payments
         WHERE obligation_id = $1 AND status = 'SUCCEEDED'
       )
       ON CONFLICT (obligation_id) DO UPDATE
         SET payment_id = EXCLUDED.payment_id
         WHERE obligation_guards.payment_id = EXCLUDED.payment_id
       RETURNING obligation_id`,
      [obligationId, paymentId],
    );
    return res.rows.length > 0;
  }

  async release(paymentId: string, client: PoolClient): Promise<void> {
    await client.query(`DELETE FROM obligation_guards WHERE payment_id = $1`, [paymentId]);
  }

  async findByObligationId(obligationId: string, client?: PoolClient): Promise<string | null> {
    const db = client ?? this.pool;
    const res = await db.query<{ payment_id: string }>(
      `SELECT payment_id FROM obligation_guards WHERE obligation_id = $1`,
      [obligationId],
    );
    if (res.rows.length === 0) return null;
    return res.rows[0].payment_id;
  }
}
