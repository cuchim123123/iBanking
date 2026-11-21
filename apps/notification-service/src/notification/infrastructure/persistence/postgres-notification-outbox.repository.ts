import type { Pool, PoolClient } from 'pg';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, uuidv7 } from '@ibanking/contracts';
import type {
  EmailDeliveryRecordedEventInput,
  NotificationOutboxPort,
} from '../../application/ports/notification-outbox.port';

export class PostgresNotificationOutboxRepository implements NotificationOutboxPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async publishDeliveryRecorded(event: EmailDeliveryRecordedEventInput): Promise<void> {
    const eventId = uuidv7();
    const now = formatUtcMicrosecondIso(new Date());
    const eventType = 'banking.email.delivery-recorded.v1';

    const envelope = {
      eventId,
      schemaVersion: 1,
      aggregateType: 'EmailJob',
      aggregateId: event.paymentId.toLowerCase(),
      aggregateVersion: Math.max(1, event.deliveryVersion),
      payerId: event.payerId.toLowerCase(),
      payerSeq: '0',
      occurredAtUs: now,
      eventType,
      payload: {
        kind: event.kind,
        paymentId: event.paymentId.toLowerCase(),
        payerId: event.payerId.toLowerCase(),
        deliveryVersion: Math.max(1, event.deliveryVersion),
        status: event.status,
        recordedAt: now,
        ...(event.errorReason ? { errorReason: event.errorReason.slice(0, 256) } : {}),
      },
    };

    await this.client.query(
      `INSERT INTO notification_outbox_events (
        id, event_type, topic, partition_key, payload, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, clock_timestamp())`,
      [
        eventId,
        eventType,
        KAFKA_TOPICS.EMAIL_EVENTS,
        event.payerId.toLowerCase(),
        JSON.stringify(envelope),
      ],
    );
  }
}
