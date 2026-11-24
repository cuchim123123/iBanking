import type { PoolClient } from 'pg';
import { formatUtcMicrosecondIso, uuidv7 } from '@ibanking/contracts';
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
    const now = new Date();
    const wrapEnvelope =
      event.eventType.startsWith('banking.') &&
      !(
        typeof event.payload === 'object' &&
        event.payload !== null &&
        'schemaVersion' in event.payload
      );

    const finalPayload: unknown = wrapEnvelope
      ? {
          eventId,
          schemaVersion: 1,
          eventType: event.eventType,
          aggregateType:
            event.aggregateType === 'Customer' ? 'CustomerAccount' : event.aggregateType,
          aggregateId: event.aggregateId,
          aggregateVersion: 1,
          payerId: event.partitionKey,
          payerSeq: '0',
          occurredAtUs: formatUtcMicrosecondIso(now),
          payload: event.payload,
        }
      : event.payload;

    if (event.eventType.startsWith('banking.')) {
      await client.query(
        `WITH wm AS (
           INSERT INTO account_watermarks (customer_id, last_seq, updated_at)
           VALUES ($6::uuid, 1, clock_timestamp())
           ON CONFLICT (customer_id)
           DO UPDATE SET
             last_seq = account_watermarks.last_seq + 1,
             updated_at = clock_timestamp()
           RETURNING last_seq::text AS seq
         )
         INSERT INTO account_outbox_events (
           id, aggregate_type, aggregate_id, event_type, topic, partition_key, payload, occurred_at
         )
         SELECT $1, $2, $3, $4, $5, $6,
                jsonb_set($7::jsonb, '{payerSeq}', to_jsonb(wm.seq)),
                clock_timestamp()
         FROM wm`,
        [
          eventId,
          event.aggregateType,
          event.aggregateId,
          event.eventType,
          event.topic,
          event.partitionKey,
          JSON.stringify(finalPayload),
        ],
      );
      return;
    }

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
        JSON.stringify(finalPayload),
      ],
    );
  }
}
