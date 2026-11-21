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
    let finalPayload: unknown = event.payload;

    let payerSeq = '0';
    if (event.topic === KAFKA_TOPICS.PAYMENT_EVENTS) {
      const watermarkRes = await client.query<{ last_seq: string }>(
        `INSERT INTO payer_watermarks (payer_id, last_seq)
         VALUES ($1, 1)
         ON CONFLICT (payer_id)
         DO UPDATE SET last_seq = payer_watermarks.last_seq + 1
         RETURNING last_seq::text`,
        [event.payerId],
      );
      payerSeq = watermarkRes.rows[0]?.last_seq ?? String(event.aggregateVersion ?? 1);
    }

    if (
      event.eventType.startsWith('banking.') &&
      !(
        typeof event.payload === 'object' &&
        event.payload !== null &&
        'schemaVersion' in event.payload
      )
    ) {
      finalPayload = {
        eventId: id,
        schemaVersion: 1,
        eventType: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        aggregateVersion: event.aggregateVersion ?? 1,
        payerId: event.payerId,
        payerSeq,
        occurredAtUs: formatUtcMicrosecondIso(now),
        payload: event.payload,
        ...(event.correlationId ? { correlationId: event.correlationId } : {}),
      };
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
