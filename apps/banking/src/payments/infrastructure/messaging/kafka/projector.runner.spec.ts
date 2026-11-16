import { describe, expect, it, vi } from 'vitest';
import {
  KAFKA_TOPICS,
  projectorDlqEnvelopeSchema,
  type BankingDomainEvent,
} from '@ibanking/contracts';
import type { BankingConfig } from '@ibanking/runtime/config';
import type {
  KafkaConsumer,
  KafkaEachMessagePayload,
  KafkaProducer,
} from '@ibanking/runtime/kafka';
import { ProjectorRunner, type ProjectorKafkaClientLike } from './projector.runner';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';

function makeKafkaPayload(input: {
  topic: string;
  partition: number;
  offset: string;
  key: string;
  value: string;
  heartbeat?: () => Promise<void>;
}): KafkaEachMessagePayload {
  return {
    topic: input.topic,
    partition: input.partition,
    heartbeat: input.heartbeat ?? (async () => undefined),
    pause: () => () => undefined,
    message: {
      key: Buffer.from(input.key),
      value: Buffer.from(input.value),
      deserializedKey: { key: null, error: null },
      deserializedValue: { value: null, error: null },
      timestamp: '0',
      attributes: 0,
      offset: input.offset,
      headers: {},
    },
  };
}

function makeConfig(): BankingConfig {
  return {
    PORT: 3113,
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
    KAFKA_CLIENT_ID: 'ibanking-projector-test',
    BANKING_WORKERS_MODE: 'external',
    EMAIL_TRANSPORT_MODE: 'kafka',
    SETTLEMENT_TRANSPORT_MODE: 'kafka',
    READ_MODEL_MODE: 'read_with_watermark_fallback',
    EMAIL_RETRY_MAX_ATTEMPTS: 5,
    EMAIL_RETRY_15S_MS: 15_000,
    EMAIL_RETRY_60S_MS: 60_000,
    SSE_ENABLED: true,
    SSE_HEARTBEAT_MS: 15_000,
    SSE_MAX_CONNECTIONS_PER_PAYER: 8,
    SSE_MAX_TOTAL_CONNECTIONS: 2_000,
    SSE_CATCHUP_LIMIT: 50,
  };
}

describe('ProjectorRunner', () => {
  it('subscribes to all 6 consolidated domain topics, commits offset after projection, and sends poison pills to DLQ', async () => {
    const subscribedTopics: string[] = [];
    const committedOffsets: Array<{ topic: string; partition: number; offset: string }> = [];
    const sentMessages: Array<{ topic: string; value: string }> = [];
    let registeredEachMessage: ((payload: KafkaEachMessagePayload) => Promise<void>) | undefined;

    const fakeProducer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      send: vi.fn(async (record: { topic: string; messages: Array<{ value: unknown }> }) => {
        for (const msg of record.messages) {
          sentMessages.push({ topic: record.topic, value: String(msg.value) });
        }
        return [];
      }),
    } as unknown as KafkaProducer;

    const fakeConsumer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      subscribe: vi.fn(async (spec: { topic?: string; topics?: Array<string | RegExp> }) => {
        if (spec.topic) subscribedTopics.push(spec.topic);
        if (spec.topics) {
          for (const topic of spec.topics) {
            subscribedTopics.push(String(topic));
          }
        }
      }),
      run: vi.fn(
        async (opts: { eachMessage: (payload: KafkaEachMessagePayload) => Promise<void> }) => {
          registeredEachMessage = opts.eachMessage;
        },
      ),
      commitOffsets: vi.fn(
        async (offsets: Array<{ topic: string; partition: number; offset: string }>) => {
          committedOffsets.push(...offsets);
        },
      ),
    } as unknown as KafkaConsumer;

    const kafkaClient: ProjectorKafkaClientLike = {
      producer: () => fakeProducer,
      consumer: () => fakeConsumer,
    };

    const execute = vi.fn(async () => ({ applied: true, maxContiguousSeq: 1n }));
    const runner = new ProjectorRunner(
      makeConfig(),
      { execute },
      {
        createKafka: () => kafkaClient,
        now: () => 1794764784000,
      },
    );

    await runner.onApplicationBootstrap();
    expect(runner.isReady()).toBe(true);
    expect(subscribedTopics).toEqual([
      KAFKA_TOPICS.PAYMENT_EVENTS,
      KAFKA_TOPICS.CUSTOMER_EVENTS,
      KAFKA_TOPICS.EMAIL_EVENTS,
      KAFKA_TOPICS.EMAIL_REQUESTS,
      KAFKA_TOPICS.TUITION_EVENTS,
      KAFKA_TOPICS.STUDENT_EVENTS,
    ]);

    const validEvent: BankingDomainEvent = {
      eventId: EVENT_ID,
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 2,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T01:00:00.000001Z',
      eventType: 'banking.payment.otp-verified.v1',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        status: 'PROCESSING',
        verifiedAt: '2026-11-16T01:00:00.000001Z',
      },
    };

    await registeredEachMessage!(
      makeKafkaPayload({
        topic: KAFKA_TOPICS.PAYMENT_EVENTS,
        partition: 0,
        key: PAYER_ID,
        value: JSON.stringify(validEvent),
        offset: '9',
      }),
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(committedOffsets[0]).toEqual({
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partition: 0,
      offset: '10',
    });

    // Malformed poison payload routes to banking.projector.dlq.v1 and advances offset
    await registeredEachMessage!(
      makeKafkaPayload({
        topic: KAFKA_TOPICS.PAYMENT_EVENTS,
        partition: 2,
        key: PAYER_ID,
        value: '{bad-json',
        offset: '41',
      }),
    );

    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.topic).toBe(KAFKA_TOPICS.PROJECTOR_DLQ);
    const dlq = projectorDlqEnvelopeSchema.parse(JSON.parse(sentMessages[0]!.value));
    expect(dlq.partition).toBe(2);
    expect(dlq.offset).toBe('41');
    expect(committedOffsets[1]).toEqual({
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partition: 2,
      offset: '42',
    });

    await runner.onApplicationShutdown();
    expect(runner.isReady()).toBe(false);
  });

  it('retries transient Read DB errors with heartbeats without sending to DLQ and rethrows non-transient errors', async () => {
    const committedOffsets: Array<{ topic: string; partition: number; offset: string }> = [];
    const sentMessages: Array<{ topic: string; value: string }> = [];
    let registeredEachMessage: ((payload: KafkaEachMessagePayload) => Promise<void>) | undefined;

    const fakeProducer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      send: vi.fn(async (record: { topic: string; messages: Array<{ value: unknown }> }) => {
        for (const msg of record.messages) {
          sentMessages.push({ topic: record.topic, value: String(msg.value) });
        }
        return [];
      }),
    } as unknown as KafkaProducer;

    const fakeConsumer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      subscribe: vi.fn(async () => undefined),
      run: vi.fn(
        async (opts: { eachMessage: (payload: KafkaEachMessagePayload) => Promise<void> }) => {
          registeredEachMessage = opts.eachMessage;
        },
      ),
      commitOffsets: vi.fn(
        async (offsets: Array<{ topic: string; partition: number; offset: string }>) => {
          committedOffsets.push(...offsets);
        },
      ),
    } as unknown as KafkaConsumer;

    let attempts = 0;
    const execute = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('connect ECONNREFUSED') as Error & { code?: string };
        err.code = 'ECONNREFUSED';
        throw err;
      }
      if (attempts === 2) {
        return { applied: true, maxContiguousSeq: 1n };
      }
      throw new Error('Unexpected SQL syntax failure');
    });

    const sleepMs = vi.fn(async () => undefined);
    const heartbeat = vi.fn(async () => undefined);

    const runner = new ProjectorRunner(
      makeConfig(),
      { execute },
      {
        createKafka: () => ({ producer: () => fakeProducer, consumer: () => fakeConsumer }),
        sleepMs,
      },
    );

    await runner.onApplicationBootstrap();

    const validEvent: BankingDomainEvent = {
      eventId: EVENT_ID,
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 2,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T01:00:00.000001Z',
      eventType: 'banking.payment.otp-verified.v1',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        status: 'PROCESSING',
        verifiedAt: '2026-11-16T01:00:00.000001Z',
      },
    };

    await registeredEachMessage!(
      makeKafkaPayload({
        topic: KAFKA_TOPICS.PAYMENT_EVENTS,
        partition: 0,
        key: PAYER_ID,
        value: JSON.stringify(validEvent),
        offset: '12',
        heartbeat,
      }),
    );

    expect(execute).toHaveBeenCalledTimes(2);
    expect(sleepMs).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(sentMessages).toHaveLength(0);
    expect(committedOffsets).toEqual([
      { topic: KAFKA_TOPICS.PAYMENT_EVENTS, partition: 0, offset: '13' },
    ]);

    await expect(
      registeredEachMessage!(
        makeKafkaPayload({
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partition: 0,
          key: PAYER_ID,
          value: JSON.stringify(validEvent),
          offset: '13',
          heartbeat,
        }),
      ),
    ).rejects.toThrow('Unexpected SQL syntax failure');

    await runner.onApplicationShutdown();
  });
});
