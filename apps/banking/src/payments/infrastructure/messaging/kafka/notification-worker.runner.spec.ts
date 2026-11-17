import { describe, expect, it, vi } from 'vitest';
import {
  emailDlqEnvelopeSchema,
  emailRetryEnvelopeSchema,
  KAFKA_TOPICS,
  type EmailRequestEvent,
} from '@ibanking/contracts';
import type { BankingConfig } from '@ibanking/runtime/config';
import type {
  KafkaConsumer,
  KafkaEachMessagePayload,
  KafkaProducer,
} from '@ibanking/runtime/kafka';
import {
  NotificationWorkerRunner,
  type NotificationKafkaClientLike,
} from './notification-worker.runner';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';

function makeConfig(overrides: Partial<BankingConfig> = {}): BankingConfig {
  return {
    PORT: 3112,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/banking',
    MONGO_READ_URI: 'mongodb://localhost:27017/banking_read?replicaSet=rs0',
    MONGO_READ_DB_NAME: 'banking_read',
    DATABASE_TIMEOUT_MS: 5000,
    DATABASE_POOL_MAX: 10,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
    PRISMA_POOL_MAX: 5,
    WORK_POLL_MS: 200,
    WORK_SWEEP_MS: 5000,
    WORK_LEASE_MS: 5000,
    WORK_ATTEMPT_LIMIT: 5,
    WORK_INQUIRY_MS: 500,
    WORK_MAX_RETRY_AFTER_MS: 60000,
    PARTNER_BANK_ID: 'IBANK-VN',
    TUITION_CALLBACK_TOKEN: '0'.repeat(32),
    BANK_PARTNER_TOKEN: '0'.repeat(32),
    ADMIN_API_TOKEN: '0'.repeat(32),
    TUITION_WINDOW_SECONDS: 900,
    OTP_HMAC_KEY: '0'.repeat(32),
    OTP_TTL_SECONDS: 300,
    OTP_ATTEMPT_LIMIT: 5,
    OTP_ISSUANCE_LIMIT: 5,
    OTP_ISSUANCE_WINDOW_SECONDS: 600,
    SMTP_HOST: 'localhost',
    SMTP_PORT: 1025,
    SMTP_TIMEOUT_MS: 5000,
    SMTP_FROM: 'noreply@ibanking.test',
    JWT_SECRET: '0'.repeat(32),
    ACCESS_TOKEN_TTL_SECONDS: 3600,
    TUITION_BASE_URL: 'http://localhost:3002',
    TUITION_TIMEOUT_MS: 5000,
    KAFKA_BROKERS: 'localhost:9092',
    KAFKA_CLIENT_ID: 'ibanking-notification-worker-test',
    BANKING_WORKERS_MODE: 'external',
    EMAIL_TRANSPORT_MODE: 'kafka',
    SETTLEMENT_TRANSPORT_MODE: 'kafka',
    READ_MODEL_MODE: 'write',
    EMAIL_RETRY_MAX_ATTEMPTS: 5,
    EMAIL_RETRY_15S_MS: 15_000,
    EMAIL_RETRY_60S_MS: 60_000,
    SSE_ENABLED: true,
    SSE_HEARTBEAT_MS: 15_000,
    SSE_MAX_CONNECTIONS_PER_PAYER: 8,
    SSE_MAX_TOTAL_CONNECTIONS: 2_000,
    SSE_CATCHUP_LIMIT: 50,
    ...overrides,
  };
}

function makeOtpEvent(expiresAt = '2026-11-16T00:05:00.000000Z'): EmailRequestEvent {
  return {
    eventId: EVENT_ID,
    schemaVersion: 1,
    aggregateType: 'EmailJob',
    aggregateId: PAYMENT_ID,
    aggregateVersion: 1,
    payerId: PAYER_ID,
    payerSeq: '1',
    occurredAtUs: '2026-11-16T00:00:00.000000Z',
    eventType: 'banking.email.otp-requested.v1',
    payload: {
      kind: 'OTP_EMAIL',
      paymentId: PAYMENT_ID,
      payerId: PAYER_ID,
      recipientEmail: 'alice@example.com',
      expiresAt,
    },
  };
}

function makeReceiptEvent(): EmailRequestEvent {
  return {
    eventId: EVENT_ID,
    schemaVersion: 1,
    aggregateType: 'EmailJob',
    aggregateId: PAYMENT_ID,
    aggregateVersion: 1,
    payerId: PAYER_ID,
    payerSeq: '2',
    occurredAtUs: '2026-11-16T00:01:00.000000Z',
    eventType: 'banking.email.receipt-requested.v1',
    payload: {
      kind: 'RECEIPT_EMAIL',
      paymentId: PAYMENT_ID,
      payerId: PAYER_ID,
      recipientEmail: 'alice@example.com',
      amountVnd: '1500000',
      completedAt: '2026-11-16T00:01:00.000000Z',
    },
  };
}

interface FakeConsumerRecord {
  groupId: string;
  topic?: string;
  eachMessage?: (payload: KafkaEachMessagePayload) => Promise<void>;
  commitOffsets: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function createFakeKafkaHarness() {
  const sent: Array<{ topic: string; messages: Array<{ key?: unknown; value?: unknown }> }> = [];
  const consumersByTopic = new Map<string, FakeConsumerRecord>();
  const consumers: FakeConsumerRecord[] = [];

  const producer = {
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    send: vi.fn(
      async (record: { topic: string; messages: Array<{ key?: unknown; value?: unknown }> }) => {
        sent.push(record);
        return [];
      },
    ),
  };

  const createKafka = (): NotificationKafkaClientLike => ({
    producer: () => producer as unknown as KafkaProducer,
    consumer: (config) => {
      const groupId = config.kafkaJS?.groupId ?? '';
      const record: FakeConsumerRecord = {
        groupId,
        commitOffsets: vi.fn(async () => undefined),
        disconnect: vi.fn(async () => undefined),
      };
      consumers.push(record);

      const consumer = {
        connect: vi.fn(async () => undefined),
        subscribe: vi.fn(async (spec: { topic?: string; topics?: Array<string | RegExp> }) => {
          const topic = spec.topic ?? String(spec.topics?.[0] ?? '');
          record.topic = topic;
          consumersByTopic.set(topic, record);
        }),
        run: vi.fn(
          async ({
            eachMessage,
          }: {
            eachMessage: (payload: KafkaEachMessagePayload) => Promise<void>;
          }) => {
            record.eachMessage = eachMessage;
          },
        ),
        commitOffsets: record.commitOffsets,
        disconnect: record.disconnect,
      };
      return consumer as unknown as KafkaConsumer;
    },
  });

  return { createKafka, producer, sent, consumers, consumersByTopic };
}

function makePayload(
  topic: string,
  offset: string,
  key: string | null,
  value: string,
  heartbeat = vi.fn(async () => undefined),
): KafkaEachMessagePayload {
  return {
    topic,
    partition: 0,
    heartbeat,
    pause: () => () => undefined,
    message: {
      key: key === null ? null : Buffer.from(key, 'utf8'),
      value: Buffer.from(value, 'utf8'),
      deserializedKey: { key: null, error: null },
      deserializedValue: { value: null, error: null },
      timestamp: '0',
      attributes: 0,
      offset,
      headers: {},
    },
  };
}

describe('NotificationWorkerRunner', () => {
  it('routes malformed JSON and invalid payloads on main topic to email DLQ and commits offset', async () => {
    const harness = createFakeKafkaHarness();
    const execute = vi.fn();
    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      {
        createKafka: harness.createKafka,
        now: () => Date.parse('2026-11-16T00:00:10.000Z'),
      },
    );

    await runner.onApplicationBootstrap();
    expect(runner.isReady()).toBe(true);

    const mainConsumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_REQUESTS)!;
    await mainConsumer.eachMessage!(
      makePayload(KAFKA_TOPICS.EMAIL_REQUESTS, '41', PAYER_ID, '{not-json'),
    );

    expect(execute).not.toHaveBeenCalled();
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].topic).toBe(KAFKA_TOPICS.EMAIL_DLQ);
    const dlq = emailDlqEnvelopeSchema.parse(JSON.parse(String(harness.sent[0].messages[0].value)));
    expect(dlq).toMatchObject({
      schemaVersion: 1,
      sourceTopic: KAFKA_TOPICS.EMAIL_REQUESTS,
      attempts: 0,
      rawKey: PAYER_ID,
      rawValue: '{not-json',
    });
    expect(mainConsumer.commitOffsets).toHaveBeenCalledWith([
      { topic: KAFKA_TOPICS.EMAIL_REQUESTS, partition: 0, offset: '42' },
    ]);

    await runner.onApplicationShutdown();
  });

  it('dispatches valid EMAIL_REQUESTS job with attempt=1 and commits offset on SENT', async () => {
    const harness = createFakeKafkaHarness();
    const execute = vi.fn(async () => ({ outcome: 'SENT' as const }));
    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      {
        createKafka: harness.createKafka,
      },
    );

    await runner.onApplicationBootstrap();
    const event = makeOtpEvent();
    const mainConsumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_REQUESTS)!;
    await mainConsumer.eachMessage!(
      makePayload(KAFKA_TOPICS.EMAIL_REQUESTS, '0', PAYER_ID, JSON.stringify(event)),
    );

    expect(execute).toHaveBeenCalledWith({ event, attempt: 1, maxAttempts: 5 });
    expect(harness.sent).toHaveLength(0);
    expect(mainConsumer.commitOffsets).toHaveBeenCalledWith([
      { topic: KAFKA_TOPICS.EMAIL_REQUESTS, partition: 0, offset: '1' },
    ]);
    await runner.onApplicationShutdown();
  });

  it('publishes RETRY outcome to 15s and 60s retry topics and sleeps with heartbeats before retry processing', async () => {
    const harness = createFakeKafkaHarness();
    let currentNow = Date.parse('2026-11-16T00:01:00.000Z');
    const sleeps: number[] = [];
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        outcome: 'RETRY',
        delayTier: '15s',
        reason: 'ECONNREFUSED smtp',
      })
      .mockResolvedValueOnce({
        outcome: 'RETRY',
        delayTier: '60s',
        reason: 'Still down',
      });

    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      {
        createKafka: harness.createKafka,
        now: () => currentNow,
        sleepMs: async (ms) => {
          sleeps.push(ms);
          currentNow += ms;
        },
      },
    );

    await runner.onApplicationBootstrap();
    const receiptEvent = makeReceiptEvent();
    const mainConsumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_REQUESTS)!;
    await mainConsumer.eachMessage!(
      makePayload(KAFKA_TOPICS.EMAIL_REQUESTS, '5', PAYER_ID, JSON.stringify(receiptEvent)),
    );

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].topic).toBe(KAFKA_TOPICS.EMAIL_RETRY_15S);
    const retry15 = emailRetryEnvelopeSchema.parse(
      JSON.parse(String(harness.sent[0].messages[0].value)),
    );
    expect(retry15.attempt).toBe(2);
    expect(retry15.deliverAfterEpochMs).toBe(Date.parse('2026-11-16T00:01:15.000Z'));

    const heartbeat = vi.fn(async () => undefined);
    const retry15Consumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_RETRY_15S)!;
    await retry15Consumer.eachMessage!(
      makePayload(KAFKA_TOPICS.EMAIL_RETRY_15S, '2', PAYER_ID, JSON.stringify(retry15), heartbeat),
    );

    expect(sleeps.reduce((sum, v) => sum + v, 0)).toBe(15_000);
    expect(heartbeat).toHaveBeenCalledTimes(8);
    expect(execute).toHaveBeenNthCalledWith(2, {
      event: receiptEvent,
      attempt: 2,
      maxAttempts: 5,
    });
    expect(harness.sent[1].topic).toBe(KAFKA_TOPICS.EMAIL_RETRY_60S);
    const retry60 = emailRetryEnvelopeSchema.parse(
      JSON.parse(String(harness.sent[1].messages[0].value)),
    );
    expect(retry60.attempt).toBe(3);
    expect(retry60.deliverAfterEpochMs).toBe(currentNow + 60_000);
    expect(retry15Consumer.commitOffsets).toHaveBeenCalledWith([
      { topic: KAFKA_TOPICS.EMAIL_RETRY_15S, partition: 0, offset: '3' },
    ]);

    await runner.onApplicationShutdown();
  });

  it('wakes up early at OTP expiresAt when OTP expires before deliverAfterEpochMs', async () => {
    const harness = createFakeKafkaHarness();
    let currentNow = Date.parse('2026-11-16T00:00:00.000Z');
    const sleeps: number[] = [];
    const execute = vi.fn(async () => ({
      outcome: 'SKIPPED' as const,
      reason: 'OTP expired',
    }));

    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      {
        createKafka: harness.createKafka,
        now: () => currentNow,
        sleepMs: async (ms) => {
          sleeps.push(ms);
          currentNow += ms;
        },
      },
    );

    await runner.onApplicationBootstrap();
    const otpEvent = makeOtpEvent('2026-11-16T00:00:03.000000Z');
    const retryEnvelope = {
      schemaVersion: 1 as const,
      originalEvent: otpEvent,
      attempt: 2,
      deliverAfterEpochMs: currentNow + 60_000,
    };

    const retry60Consumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_RETRY_60S)!;
    await retry60Consumer.eachMessage!(
      makePayload(KAFKA_TOPICS.EMAIL_RETRY_60S, '9', PAYER_ID, JSON.stringify(retryEnvelope)),
    );

    expect(sleeps.reduce((sum, v) => sum + v, 0)).toBe(3_000);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(retry60Consumer.commitOffsets).toHaveBeenCalledWith([
      { topic: KAFKA_TOPICS.EMAIL_RETRY_60S, partition: 0, offset: '10' },
    ]);

    await runner.onApplicationShutdown();
  });

  it('publishes exhausted DLQ jobs to banking.email.dlq.v1 and commits offset', async () => {
    const harness = createFakeKafkaHarness();
    const execute = vi.fn(async () => ({
      outcome: 'DLQ' as const,
      reason: 'SMTP permanently unavailable after 5 attempts',
    }));
    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      {
        createKafka: harness.createKafka,
        now: () => Date.parse('2026-11-16T00:02:00.000Z'),
      },
    );

    await runner.onApplicationBootstrap();
    const receiptEvent = makeReceiptEvent();
    const retry60Consumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_RETRY_60S)!;
    await retry60Consumer.eachMessage!(
      makePayload(
        KAFKA_TOPICS.EMAIL_RETRY_60S,
        '7',
        PAYER_ID,
        JSON.stringify({
          schemaVersion: 1,
          originalEvent: receiptEvent,
          attempt: 5,
          deliverAfterEpochMs: Date.parse('2026-11-16T00:01:59.000Z'),
        }),
      ),
    );

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].topic).toBe(KAFKA_TOPICS.EMAIL_DLQ);
    const dlq = emailDlqEnvelopeSchema.parse(JSON.parse(String(harness.sent[0].messages[0].value)));
    expect(dlq.attempts).toBe(5);
    expect(dlq.sourceTopic).toBe(KAFKA_TOPICS.EMAIL_RETRY_60S);
    expect(retry60Consumer.commitOffsets).toHaveBeenCalledWith([
      { topic: KAFKA_TOPICS.EMAIL_RETRY_60S, partition: 0, offset: '8' },
    ]);

    await runner.onApplicationShutdown();
  });

  it('aborts pending retry delay on shutdown without committing offset', async () => {
    const harness = createFakeKafkaHarness();
    const execute = vi.fn();
    let releaseSleep!: () => void;
    const sleepPromise = new Promise<void>((resolve) => {
      releaseSleep = resolve;
    });

    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      {
        createKafka: harness.createKafka,
        now: () => Date.parse('2026-11-16T00:00:00.000Z'),
        sleepMs: async (_ms, signal) => {
          if (signal.aborted) throw new Error('aborted');
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            void sleepPromise.then(() => releaseSleep());
          });
        },
      },
    );

    await runner.onApplicationBootstrap();
    const retry15Consumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_RETRY_15S)!;
    const pendingMessage = retry15Consumer.eachMessage!(
      makePayload(
        KAFKA_TOPICS.EMAIL_RETRY_15S,
        '11',
        PAYER_ID,
        JSON.stringify({
          schemaVersion: 1,
          originalEvent: makeReceiptEvent(),
          attempt: 2,
          deliverAfterEpochMs: Date.parse('2026-11-16T00:00:15.000Z'),
        }),
      ),
    );

    await runner.onApplicationShutdown();
    await expect(pendingMessage).rejects.toThrow('aborted');
    expect(execute).not.toHaveBeenCalled();
    expect(retry15Consumer.commitOffsets).not.toHaveBeenCalled();
  });

  it('remains idle and ready when EMAIL_TRANSPORT_MODE is legacy', async () => {
    const harness = createFakeKafkaHarness();
    const runner = new NotificationWorkerRunner(
      makeConfig({ EMAIL_TRANSPORT_MODE: 'legacy' }),
      { execute: vi.fn() },
      { createKafka: harness.createKafka },
    );

    await runner.onApplicationBootstrap();
    expect(runner.isReady()).toBe(true);
    expect(harness.consumers).toHaveLength(0);
    await runner.onApplicationShutdown();
  });

  it('retries transient database errors (40P01) with heartbeat before committing offset', async () => {
    const harness = createFakeKafkaHarness();
    let calls = 0;
    const execute = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      }
      return { outcome: 'SENT' as const };
    });
    const sleepMs = vi.fn(async () => undefined);
    const heartbeat = vi.fn(async () => undefined);
    const runner = new NotificationWorkerRunner(
      makeConfig(),
      { execute },
      { createKafka: harness.createKafka, sleepMs },
    );

    await runner.onApplicationBootstrap();
    const mainConsumer = harness.consumersByTopic.get(KAFKA_TOPICS.EMAIL_REQUESTS)!;
    await mainConsumer.eachMessage!(
      makePayload(
        KAFKA_TOPICS.EMAIL_REQUESTS,
        '7',
        PAYER_ID,
        JSON.stringify(makeOtpEvent()),
        heartbeat,
      ),
    );

    expect(execute).toHaveBeenCalledTimes(2);
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(sleepMs).toHaveBeenCalledTimes(1);
    expect(mainConsumer.commitOffsets).toHaveBeenCalledWith([
      { topic: KAFKA_TOPICS.EMAIL_REQUESTS, partition: 0, offset: '8' },
    ]);
    await runner.onApplicationShutdown();
  });
});
