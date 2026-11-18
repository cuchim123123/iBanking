import { describe, expect, it, vi } from 'vitest';
import { KAFKA_TOPICS, type EmailRequestEvent } from '@ibanking/contracts';
import type { NotificationConfig } from '@ibanking/runtime';
import { NotificationKafkaRunner } from './notification-kafka.runner';

describe('NotificationKafkaRunner', () => {
  const dummyConfig: NotificationConfig = {
    DATABASE_URL: 'postgres://notif_user:notif_password@localhost:5432/notification_db',
    KAFKA_BROKERS: 'localhost:9092',
    KAFKA_CLIENT_ID: 'notification-service',
    EMAIL_TRANSPORT_MODE: 'kafka',
    EMAIL_RETRY_15S_MS: 15_000,
    EMAIL_RETRY_60S_MS: 60_000,
    EMAIL_RETRY_MAX_ATTEMPTS: 3,
    SMTP_HOST: 'localhost',
    SMTP_PORT: 1025,
    SMTP_TIMEOUT_MS: 5000,
    SMTP_FROM: 'no-reply@ibanking.local',
    VERIFICATION_SERVICE_GRPC: 'localhost:50052',
    HTTP_PORT: 3105,
  };

  const sampleEvent: EmailRequestEvent = {
    eventId: '11111111-1111-4111-8111-111111111111',
    schemaVersion: 1,
    aggregateType: 'EmailJob',
    aggregateId: '22222222-2222-4222-8222-222222222222',
    aggregateVersion: 1,
    payerId: '33333333-3333-4333-8333-333333333333',
    payerSeq: '1',
    occurredAtUs: '2026-11-18T00:00:00.000000Z',
    eventType: 'banking.email.otp-requested.v1',
    payload: {
      kind: 'OTP_EMAIL',
      paymentId: '22222222-2222-4222-8222-222222222222',
      payerId: '33333333-3333-4333-8333-333333333333',
      recipientEmail: 'payer@example.com',
      expiresAt: '2026-11-18T00:05:00.000000Z',
    },
  };

  it('routes poison message directly to DLQ without executing handler', async () => {
    const published: Array<{ topic: string; key: string; value: string }> = [];
    const mockProducer = {
      send: vi.fn(async (record) => {
        published.push({
          topic: record.topic,
          key: record.messages[0].key,
          value: record.messages[0].value,
        });
      }),
    };

    const handler = {
      execute: vi.fn(),
    };

    const runner = new NotificationKafkaRunner(dummyConfig, handler);
    // Inject mock producer
    (runner as unknown as { producer: typeof mockProducer }).producer = mockProducer;

    await runner.handleRawMessage({
      topic: KAFKA_TOPICS.EMAIL_REQUESTS,
      rawKey: 'key-1',
      rawValue: '{bad json',
      heartbeat: vi.fn(),
    });

    expect(handler.execute).not.toHaveBeenCalled();
    expect(published).toHaveLength(1);
    expect(published[0].topic).toBe(KAFKA_TOPICS.EMAIL_DLQ);
    expect(published[0].value).toContain('Malformed JSON payload');
  });

  it('dispatches valid message to handler and publishes to retry topic when RETRY outcome returned', async () => {
    const published: Array<{ topic: string; key: string; value: string }> = [];
    const mockProducer = {
      send: vi.fn(async (record) => {
        published.push({
          topic: record.topic,
          key: record.messages[0].key,
          value: record.messages[0].value,
        });
      }),
    };

    const handler = {
      execute: vi.fn().mockResolvedValue({
        outcome: 'RETRY',
        delayTier: '15s',
        reason: 'SMTP connection timeout',
      }),
    };

    const runner = new NotificationKafkaRunner(dummyConfig, handler, {
      now: () => 1000,
    });
    (runner as unknown as { producer: typeof mockProducer }).producer = mockProducer;

    await runner.handleRawMessage({
      topic: KAFKA_TOPICS.EMAIL_REQUESTS,
      rawKey: sampleEvent.payerId,
      rawValue: JSON.stringify(sampleEvent),
      heartbeat: vi.fn(),
    });

    expect(handler.execute).toHaveBeenCalledWith({
      event: sampleEvent,
      attempt: 1,
      maxAttempts: 3,
    });

    expect(published).toHaveLength(1);
    expect(published[0].topic).toBe(KAFKA_TOPICS.EMAIL_RETRY_15S);
    expect(published[0].value).toContain('SMTP connection timeout');
    expect(published[0].value).toContain('"attempt":2');
  });

  it('routes to DLQ when handler returns DLQ outcome', async () => {
    const published: Array<{ topic: string; key: string; value: string }> = [];
    const mockProducer = {
      send: vi.fn(async (record) => {
        published.push({
          topic: record.topic,
          key: record.messages[0].key,
          value: record.messages[0].value,
        });
      }),
    };

    const handler = {
      execute: vi.fn().mockResolvedValue({
        outcome: 'DLQ',
        reason: 'Max retry attempts exhausted',
      }),
    };

    const runner = new NotificationKafkaRunner(dummyConfig, handler, {
      now: () => 1000,
    });
    (runner as unknown as { producer: typeof mockProducer }).producer = mockProducer;

    await runner.handleRawMessage({
      topic: KAFKA_TOPICS.EMAIL_REQUESTS,
      rawKey: sampleEvent.payerId,
      rawValue: JSON.stringify(sampleEvent),
      heartbeat: vi.fn(),
    });

    expect(published).toHaveLength(1);
    expect(published[0].topic).toBe(KAFKA_TOPICS.EMAIL_DLQ);
    expect(published[0].value).toContain('Max retry attempts exhausted');
  });
});
