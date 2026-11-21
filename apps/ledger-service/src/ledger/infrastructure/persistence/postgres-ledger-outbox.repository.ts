import { uuidv7 } from '@ibanking/contracts';
import type { Pool, PoolClient } from 'pg';
import type { LedgerOutboxPort } from '../../application/ports/ledger-outbox.port';

export class PostgresLedgerOutboxRepository implements LedgerOutboxPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async append(event: {
    aggregateType: string;
    aggregateId: string;
    eventType: string;
    topic: string;
    partitionKey: string;
    payload: unknown;
  }): Promise<void> {
    await this.client.query(
      `INSERT INTO ledger_outbox_events (
         id, aggregate_type, aggregate_id, event_type, topic, partition_key, payload, occurred_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())`,
      [
        uuidv7(),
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
