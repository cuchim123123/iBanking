import type { PoolClient } from 'pg';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, uuidv7 } from '@ibanking/contracts';
import type { PaymentOutboxPort } from '../../application/ports/payment.ports';

export class PostgresPaymentOutboxRepository implements PaymentOutboxPort {
  async append(
    event: {
      aggregateType: string;
      aggregateId: string;
      aggregateVersion: number;
      payerId: string;
      eventType: string;
      topic: string;
      partitionKey: string;
      correlationId?: string;
      causationId?: string;
      payload: unknown;
    },
    client: PoolClient,
  ): Promise<void> {
    const id = uuidv7();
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
          eventId: id,
          schemaVersion: 1,
          eventType: event.eventType,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
          aggregateVersion: event.aggregateVersion ?? 1,
          payerId: event.payerId,
          payerSeq: '0',
          occurredAtUs: formatUtcMicrosecondIso(now),
          payload: event.payload,
          ...(event.correlationId ? { correlationId: event.correlationId } : {}),
        }
      : event.payload;

    if (event.topic === KAFKA_TOPICS.PAYMENT_EVENTS) {
      await client.query(
        `WITH wm AS (
           INSERT INTO payer_watermarks (payer_id, last_seq)
           VALUES ($5::uuid, 1)
           ON CONFLICT (payer_id)
           DO UPDATE SET last_seq = payer_watermarks.last_seq + 1
           RETURNING last_seq::text AS seq
         )
         INSERT INTO payment_outbox_events (
           id, aggregate_type, aggregate_id, aggregate_version,
           payer_id, event_type, topic, partition_key,
           correlation_id, causation_id, payload, occurred_at
         )
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                CASE
                  WHEN $12::boolean THEN jsonb_set($11::jsonb, '{payerSeq}', to_jsonb(wm.seq))
                  ELSE $11::jsonb
                END,
                clock_timestamp()
         FROM wm`,
        [
          id,
          event.aggregateType,
          event.aggregateId,
          event.aggregateVersion,
          event.payerId,
          event.eventType,
          event.topic,
          event.partitionKey,
          event.correlationId ?? null,
          event.causationId ?? null,
          JSON.stringify(finalPayload),
          wrapEnvelope,
        ],
      );
      return;
    }

    await client.query(
      `INSERT INTO payment_outbox_events (
         id, aggregate_type, aggregate_id, aggregate_version,
         payer_id, event_type, topic, partition_key,
         correlation_id, causation_id, payload, occurred_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, clock_timestamp())`,
      [
        id,
        event.aggregateType,
        event.aggregateId,
        event.aggregateVersion,
        event.payerId,
        event.eventType,
        event.topic,
        event.partitionKey,
        event.correlationId ?? null,
        event.causationId ?? null,
        JSON.stringify(finalPayload),
      ],
    );
  }
}
