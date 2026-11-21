import type { Pool, PoolClient } from 'pg';
import type { ConsumerInboxPort } from '../../application/ports/consumer-inbox.port';

export class PostgresConsumerInboxRepository implements ConsumerInboxPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async recordIfNew(consumerName: string, eventId: string, eventType: string): Promise<boolean> {
    const res = await this.client.query<{ event_id: string }>(
      `INSERT INTO consumer_inbox (consumer_name, event_id, event_type, processed_at)
       VALUES ($1, $2, $3, clock_timestamp())
       ON CONFLICT (consumer_name, event_id) DO NOTHING
       RETURNING event_id`,
      [consumerName, eventId, eventType],
    );
    return res.rows.length > 0;
  }
}
