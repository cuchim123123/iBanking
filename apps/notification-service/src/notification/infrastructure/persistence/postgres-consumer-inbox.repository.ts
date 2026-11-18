import type { PoolClient } from 'pg';
import type { ConsumerInboxPort } from '../../application/ports/consumer-inbox.port';

export class PostgresConsumerInboxRepository implements ConsumerInboxPort {
  constructor(private readonly client: PoolClient) {}

  async isProcessed(consumerName: string, eventId: string): Promise<boolean> {
    const result = await this.client.query(
      `SELECT 1 FROM consumer_inbox WHERE consumer_name = $1 AND event_id = $2`,
      [consumerName, eventId],
    );
    return result.rows.length > 0;
  }

  async markProcessed(consumerName: string, eventId: string, eventType: string): Promise<void> {
    await this.client.query(
      `INSERT INTO consumer_inbox (consumer_name, event_id, event_type, processed_at)
       VALUES ($1, $2, $3, clock_timestamp())
       ON CONFLICT (consumer_name, event_id) DO NOTHING`,
      [consumerName, eventId, eventType],
    );
  }
}
