import type { PoolClient } from 'pg';
import { uuidv7 } from '@ibanking/contracts';
import type { AccountOutboxPort } from '../../application/ports/account.ports';

export class PostgresAccountOutboxRepository implements AccountOutboxPort {
  async append(
    event: {
      aggregateType: string;
      aggregateId: string;
      eventType: string;
      topic: string;
      partitionKey: string;
      payload: unknown;
    },
    client: PoolClient,
  ): Promise<void> {
    const eventId = uuidv7();
    await client.query(
      `INSERT INTO account_outbox_events (id, aggregate_type, aggregate_id, event_type, topic, partition_key, payload, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())`,
      [
        eventId,
        event.aggregateType,
        event.aggregateId,
        event.eventType,
        event.topic,
        event.partitionKey,
        JSON.stringify(event.payload),
      ],
    );
  }
}
