import { Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { UniversityInboxPort, TransactionHandle } from '../../application/ports/payment.ports';

@Injectable()
export class PostgresUniversityInboxRepository implements UniversityInboxPort {
  constructor(private readonly pool: Pool) {}

  async recordIfNew(
    eventId: string,
    paymentId: string,
    evidence: unknown,
    tx?: TransactionHandle,
  ): Promise<boolean> {
    const client = (tx as PoolClient) ?? this.pool;
    const res = await client.query<{ event_id: string }>(
      `INSERT INTO university_inbox (event_id, payment_id, evidence)
       VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, paymentId, JSON.stringify(evidence)],
    );
    return res.rows.length > 0;
  }
}
