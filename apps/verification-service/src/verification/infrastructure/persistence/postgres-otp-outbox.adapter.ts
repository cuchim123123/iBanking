import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { formatUtcMicrosecondIso } from '@ibanking/contracts';
import type {
  OtpEmailRequestedEvent,
  OtpFailedOutboxEvent,
  OtpOutboxPort,
  OtpVerifiedOutboxEvent,
} from '../../application/ports/otp-outbox.port';

export class PostgresOtpOutboxAdapter implements OtpOutboxPort {
  constructor(private readonly client: PoolClient) {}

  async publishOtpEmailRequested(event: OtpEmailRequestedEvent): Promise<void> {
    const eventId = event.challengeId ?? randomUUID();
    const eventType = 'banking.email.otp-requested.v1';
    const topic = 'banking.email.requests.v1';
    const partitionKey = event.payerId;

    const envelope = {
      eventId,
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: event.paymentId,
      aggregateVersion: event.generation ?? 1,
      payerId: event.payerId,
      payerSeq: '0',
      occurredAtUs: formatUtcMicrosecondIso(new Date()),
      eventType,
      payload: {
        kind: 'OTP_EMAIL',
        paymentId: event.paymentId,
        payerId: event.payerId,
        recipientEmail: event.recipientEmail,
        expiresAt: formatUtcMicrosecondIso(event.expiresAt),
        ...(event.challengeId ? { challengeId: event.challengeId } : {}),
      },
    };

    await this.client.query(
      `INSERT INTO otp_outbox_events (
        id, event_type, topic, partition_key, payload, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, clock_timestamp())
      ON CONFLICT (id) DO NOTHING`,
      [eventId, eventType, topic, partitionKey, JSON.stringify(envelope)],
    );
  }

  async publishOtpVerified(event: OtpVerifiedOutboxEvent): Promise<void> {
    const eventId = randomUUID();
    const eventType = 'banking.verification.otp-verified.v1';
    const topic = 'banking.verification.events.v1';
    const partitionKey = event.payerId;

    const envelope = {
      eventId,
      schemaVersion: 1,
      eventType,
      occurredAtUs: formatUtcMicrosecondIso(new Date()),
      payload: {
        paymentId: event.paymentId,
        payerId: event.payerId,
        ...(event.verifyIdempotencyKey ? { verifyIdempotencyKey: event.verifyIdempotencyKey } : {}),
      },
    };

    await this.client.query(
      `INSERT INTO otp_outbox_events (
        id, event_type, topic, partition_key, payload, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, clock_timestamp())`,
      [eventId, eventType, topic, partitionKey, JSON.stringify(envelope)],
    );
  }

  async publishOtpFailed(event: OtpFailedOutboxEvent): Promise<void> {
    const eventId = randomUUID();
    const eventType = 'banking.verification.otp-failed.v1';
    const topic = 'banking.verification.events.v1';
    const partitionKey = event.payerId;

    const envelope = {
      eventId,
      schemaVersion: 1,
      eventType,
      occurredAtUs: formatUtcMicrosecondIso(new Date()),
      payload: {
        paymentId: event.paymentId,
        payerId: event.payerId,
        reason: event.reason === 'LOCKED' ? 'OTP_ATTEMPTS_EXCEEDED' : 'OTP_EXPIRED',
      },
    };

    await this.client.query(
      `INSERT INTO otp_outbox_events (
        id, event_type, topic, partition_key, payload, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, clock_timestamp())`,
      [eventId, eventType, topic, partitionKey, JSON.stringify(envelope)],
    );
  }
}
