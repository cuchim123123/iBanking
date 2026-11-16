import { describe, expect, it, vi } from 'vitest';
import { KAFKA_TOPICS, type BankingDomainEvent } from '@ibanking/contracts';
import { loadConfig } from '@ibanking/runtime/config';
import type { KafkaConsumer, KafkaEachMessagePayload } from '@ibanking/runtime/kafka';
import type { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';
import { SseKafkaConsumerRunner } from './sse-kafka-consumer.runner';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';
const JOURNAL_ID = '66666666-6666-4666-8666-666666666666';

function makeTestConfig() {
  return loadConfig('banking', {
    PORT: '3101',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/banking',
    DATABASE_TIMEOUT_MS: '5000',
    PARTNER_BANK_ID: 'ibanking',
    TUITION_CALLBACK_TOKEN: 'dev_callback_token_32_characters_',
    BANK_PARTNER_TOKEN: 'dev_partner_token_32_characters__',
    TUITION_WINDOW_SECONDS: '900',
    OTP_HMAC_KEY: 'dev_otp_hmac_key_32_chars_minimum',
    OTP_TTL_SECONDS: '300',
    OTP_ATTEMPT_LIMIT: '5',
    OTP_ISSUANCE_LIMIT: '12',
    OTP_ISSUANCE_WINDOW_SECONDS: '300',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    SMTP_TIMEOUT_MS: '3000',
    SMTP_FROM: 'noreply@example.test',
    JWT_SECRET: 'dev_jwt_secret_at_least_32_characters',
    ACCESS_TOKEN_TTL_SECONDS: '900',
    TUITION_BASE_URL: 'http://localhost:3102',
    TUITION_TIMEOUT_MS: '2000',
    WORK_POLL_MS: '200',
    WORK_LEASE_MS: '30000',
    WORK_ATTEMPT_LIMIT: '20',
    WORK_INQUIRY_MS: '500',
    KAFKA_BROKERS: 'kafka:9092',
    KAFKA_CLIENT_ID: 'ibanking-banking',
  });
}

function makePayload(raw: string): KafkaEachMessagePayload {
  return {
    topic: KAFKA_TOPICS.PAYMENT_EVENTS,
    partition: 0,
    heartbeat: async () => undefined,
    pause: () => () => undefined,
    message: {
      key: Buffer.from(PAYER_ID),
      value: Buffer.from(raw),
      deserializedKey: { key: null, error: null },
      deserializedValue: { value: null, error: null },
      timestamp: '0',
      attributes: 0,
      offset: '0',
      headers: {},
    },
  };
}

describe('SseKafkaConsumerRunner', () => {
  it('uses an instance-unique consumer group, tailing mode, and delivers committed events', async () => {
    const subscribedTopics: string[] = [];
    let capturedGroupId = '';
    let capturedFromBeginning: boolean | undefined;
    let capturedMetadataMaxAge: number | undefined;
    let eachMessage: ((payload: KafkaEachMessagePayload) => Promise<void>) | undefined;

    const fakeConsumer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      subscribe: vi.fn(async (spec: { topics?: Array<string | RegExp> }) => {
        for (const t of spec.topics ?? []) {
          subscribedTopics.push(String(t));
        }
      }),
      run: vi.fn(
        async (cfg: { eachMessage?: (payload: KafkaEachMessagePayload) => Promise<void> }) => {
          eachMessage = cfg.eachMessage;
        },
      ),
      clusterId: vi.fn(async () => 'cluster-1'),
    } as unknown as KafkaConsumer;

    const coordinator = {
      onCommittedDomainEvent: vi.fn(async () => 1),
      onKafkaHealthChanged: vi.fn(async () => undefined),
    } as unknown as SseNotificationCoordinator;

    const runner = new SseKafkaConsumerRunner(makeTestConfig(), coordinator, {
      instanceId: 'banking-replica-2',
      watchdogMs: 60_000,
      createKafka: () => ({
        consumer: (cfg) => {
          capturedGroupId = cfg.kafkaJS?.groupId ?? '';
          capturedFromBeginning = cfg.kafkaJS?.fromBeginning;
          capturedMetadataMaxAge = cfg.kafkaJS?.metadataMaxAge;
          return fakeConsumer;
        },
      }),
    });

    await runner.start();

    expect(capturedGroupId).toBe('banking-sse-banking-replica-2-v1');
    expect(capturedFromBeginning).toBe(false);
    expect(capturedMetadataMaxAge).toBe(5_000);
    expect(subscribedTopics).toEqual([
      KAFKA_TOPICS.PAYMENT_EVENTS,
      KAFKA_TOPICS.CUSTOMER_EVENTS,
      KAFKA_TOPICS.EMAIL_EVENTS,
    ]);
    expect(runner.isKafkaStreamReady()).toBe(true);
    expect(coordinator.onKafkaHealthChanged).toHaveBeenCalledWith(true);

    const domainEvent: BankingDomainEvent = {
      eventId: EVENT_ID,
      schemaVersion: 1,
      occurredAtUs: '2026-01-01T00:00:00.000000Z',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 2,
      payerId: PAYER_ID,
      payerSeq: '42',
      eventType: 'banking.payment.captured.v1',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: INVOICE_ID,
        amountVnd: '500000',
        recipientEmail: 'payer@example.test',
        journalId: JOURNAL_ID,
        completedAt: '2026-01-01T00:00:00.000000Z',
      },
    };

    await eachMessage?.(makePayload(JSON.stringify(domainEvent)));
    expect(coordinator.onCommittedDomainEvent).toHaveBeenCalledWith(domainEvent);

    // Invalid payloads do not throw or break the consumer loop.
    await expect(runner.handleMessage(makePayload('{bad-json'))).resolves.toBeUndefined();
    await expect(
      runner.handleMessage(makePayload(JSON.stringify({ nope: true }))),
    ).resolves.toBeUndefined();

    await runner.stop();
    expect(runner.isKafkaStreamReady()).toBe(false);
  });

  it('retries failed Kafka startup and signals fallback + recovery via watchdog', async () => {
    vi.useFakeTimers();
    try {
      let connectAttempts = 0;
      let brokerHealthy = true;

      const fakeConsumer = {
        connect: vi.fn(async () => {
          connectAttempts += 1;
          if (connectAttempts === 1) {
            throw new Error('broker offline');
          }
        }),
        disconnect: vi.fn(async () => undefined),
        subscribe: vi.fn(async () => undefined),
        run: vi.fn(async () => undefined),
        dependentAdmin: () => ({
          connect: vi.fn(async () => undefined),
          disconnect: vi.fn(async () => undefined),
          fetchTopicMetadata: vi.fn(async () => {
            if (!brokerHealthy) {
              throw new Error('timed out');
            }
            return [];
          }),
        }),
      } as unknown as KafkaConsumer;

      const healthChanges: boolean[] = [];
      const coordinator = {
        onCommittedDomainEvent: vi.fn(async () => 0),
        onKafkaHealthChanged: vi.fn(async (ready: boolean) => {
          healthChanges.push(ready);
        }),
      } as unknown as SseNotificationCoordinator;

      const runner = new SseKafkaConsumerRunner(makeTestConfig(), coordinator, {
        instanceId: 'banking-1',
        retryDelayMs: 50,
        watchdogMs: 50,
        createKafka: () => ({
          consumer: () => fakeConsumer,
        }),
      });

      runner.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(10);
      expect(runner.isKafkaStreamReady()).toBe(false);

      await vi.advanceTimersByTimeAsync(60);
      expect(connectAttempts).toBe(2);
      expect(runner.isKafkaStreamReady()).toBe(true);
      expect(healthChanges).toEqual([true]);

      brokerHealthy = false;
      await vi.advanceTimersByTimeAsync(60);
      expect(runner.isKafkaStreamReady()).toBe(false);
      expect(healthChanges).toEqual([true, false]);

      brokerHealthy = true;
      await vi.advanceTimersByTimeAsync(60);
      expect(runner.isKafkaStreamReady()).toBe(true);
      expect(healthChanges).toEqual([true, false, true]);

      await runner.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
