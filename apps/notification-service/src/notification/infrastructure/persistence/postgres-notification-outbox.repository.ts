import type { NotificationConfig } from '@ibanking/runtime/config';
import { emailDlqEnvelopeSchema, emailRetryEnvelopeSchema } from '@ibanking/contracts';
import type { Pool, PoolClient } from 'pg';
import { formatUtcMicrosecondIso, KAFKA_TOPICS, uuidv7 } from '@ibanking/contracts';
import type {
  EmailDeliveryRecordedEventInput,
  NotificationOutboxPort,
} from '../../application/ports/notification-outbox.port';

export class PostgresNotificationOutboxRepository implements NotificationOutboxPort {
  constructor(
    private readonly client: Pool | PoolClient,
    private readonly retryDelays: Pick<
      NotificationConfig,
      'EMAIL_RETRY_15S_MS' | 'EMAIL_RETRY_60S_MS'
    >,
  ) {}

  async publishFailureAction(
    action: Parameters<NotificationOutboxPort['publishFailureAction']>[0],
  ): Promise<void> {
    const payerId = action.event.payload.payerId;
    if (action.exhausted) {
      const redacted = {
        ...action.event,
        payload: { ...action.event.payload, recipientEmail: '***@redacted' },
      };
      const payload = emailDlqEnvelopeSchema.parse({
        schemaVersion: 1,
        failedAtUs: formatUtcMicrosecondIso(action.recordedAt),
        sourceTopic: action.sourceTopic ?? KAFKA_TOPICS.EMAIL_REQUESTS,
        reason: action.reason.slice(0, 512),
        attempts: action.attempt,
        rawKey: payerId,
        rawValue: JSON.stringify(redacted),
      });
      await this.append(uuidv7(), KAFKA_TOPICS.EMAIL_DLQ, KAFKA_TOPICS.EMAIL_DLQ, payerId, payload);
      return;
    }
    const first = action.attempt === 1;
    const topic = first ? KAFKA_TOPICS.EMAIL_RETRY_15S : KAFKA_TOPICS.EMAIL_RETRY_60S;
    const delay = first ? this.retryDelays.EMAIL_RETRY_15S_MS : this.retryDelays.EMAIL_RETRY_60S_MS;
    const payload = emailRetryEnvelopeSchema.parse({
      schemaVersion: 1,
      originalEvent: action.event,
      attempt: action.attempt + 1,
      deliverAfterEpochMs: action.recordedAt.getTime() + delay,
      lastError: action.reason.slice(0, 256),
    });
    await this.append(uuidv7(), topic, topic, payerId, payload);
  }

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

    await this.append(
      eventId,
      eventType,
      KAFKA_TOPICS.EMAIL_EVENTS,
      event.payerId.toLowerCase(),
      envelope,
    );
  }

  private async append(
    id: string,
    kind: string,
    topic: string,
    key: string,
    payload: unknown,
  ): Promise<void> {
    await this.client.query(
      `INSERT INTO notification_outbox_events (id, event_type, topic, partition_key, payload, occurred_at)
       VALUES ($1,$2,$3,$4,$5,clock_timestamp())`,
      [id, kind, topic, key, JSON.stringify(payload)],
    );
  }
}
