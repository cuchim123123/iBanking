import { Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { ConsumerInboxPort, TransactionHandle } from '../../application/ports/account.ports';

@Injectable()
export class PostgresConsumerInboxRepository implements ConsumerInboxPort {
  constructor(private readonly pool: Pool) {}

  async recordIfNew(
    consumerName: string,
    eventId: string,
    eventType: string,
    tx?: TransactionHandle,
  ): Promise<boolean> {
    const client = (tx as PoolClient) ?? this.pool;
    const res = await client.query<{ event_id: string }>(
      `INSERT INTO consumer_inbox (consumer_name, event_id, event_type, processed_at)
       VALUES ($1, $2, $3, clock_timestamp())
       ON CONFLICT (consumer_name, event_id) DO NOTHING
       RETURNING event_id`,
      [consumerName, eventId, eventType],
    );
    return res.rows.length > 0;
  }
}
