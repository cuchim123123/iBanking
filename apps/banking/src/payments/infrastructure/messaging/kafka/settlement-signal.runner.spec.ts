import { describe, expect, it, vi } from 'vitest';
import { KAFKA_TOPICS, type SettlementSignalEvent } from '@ibanking/contracts';
import type { BankingConfig } from '@ibanking/runtime/config';
import type { KafkaConsumer, KafkaEachMessagePayload } from '@ibanking/runtime/kafka';
import {
  SettlementSignalRunner,
  type SettlementSignalKafkaClientLike,
} from './settlement-signal.runner';

function makeConfig(overrides: Partial<BankingConfig> = {}): BankingConfig {
  return {
    PORT: 3111,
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
    KAFKA_CLIENT_ID: 'ibanking-settlement-worker-test',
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
    ...overrides,
  };
}

function makeMessage(value: unknown): KafkaEachMessagePayload {
  return {
    topic: KAFKA_TOPICS.SETTLEMENT_SIGNALS,
    partition: 0,
    heartbeat: async () => undefined,
    pause: () => () => undefined,
    message: {
      key: Buffer.from('11111111-1111-4111-8111-111111111111'),
      value: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
      deserializedKey: { key: null, error: null },
      deserializedValue: { value: null, error: null },
      headers: {},
      timestamp: '0',
      attributes: 0,
      offset: '0',
    },
  };
}

describe('SettlementSignalRunner', () => {
  it('subscribes to banking.settlement.signals.v1 and triggers REVALIDATE and RESOLVE runners', async () => {
    const subscribed: string[] = [];
    let eachMessage: ((payload: KafkaEachMessagePayload) => Promise<void>) | undefined;

    const fakeConsumer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      subscribe: vi.fn(async (spec: { topic?: string; topics?: Array<string | RegExp> }) => {
        if (spec.topic) subscribed.push(spec.topic);
        if (spec.topics) {
          for (const topic of spec.topics) subscribed.push(String(topic));
        }
      }),
      run: vi.fn(
        async (opts: { eachMessage: (payload: KafkaEachMessagePayload) => Promise<void> }) => {
          eachMessage = opts.eachMessage;
        },
      ),
    } as unknown as KafkaConsumer;

    const kafkaClient: SettlementSignalKafkaClientLike = {
      consumer: () => fakeConsumer,
    };

    const triggerRevalidate = vi.fn();
    const triggerResolve = vi.fn();
    const runner = new SettlementSignalRunner(
      makeConfig(),
      { triggerRevalidate, triggerResolve },
      { createKafka: () => kafkaClient },
    );

    expect(runner.isReady()).toBe(false);
    await runner.start();

    expect(runner.isReady()).toBe(true);
    expect(subscribed).toEqual([KAFKA_TOPICS.SETTLEMENT_SIGNALS]);

    const revalidateEvent: SettlementSignalEvent = {
      signalId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      schemaVersion: 1,
      signalType: 'banking.settlement.revalidate-requested.v1',
      paymentId: '11111111-1111-4111-8111-111111111111',
      payerId: '22222222-2222-4222-8222-222222222222',
      occurredAtUs: '2026-11-16T01:02:03.000001Z',
    };
    const resolveEvent: SettlementSignalEvent = {
      ...revalidateEvent,
      signalId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      signalType: 'banking.settlement.resolve-requested.v1',
    };

    await eachMessage?.(makeMessage(revalidateEvent));
    await eachMessage?.(makeMessage(resolveEvent));
    await eachMessage?.(makeMessage('{invalid json'));
    await eachMessage?.(makeMessage({ bad: true }));

    expect(triggerRevalidate).toHaveBeenCalledTimes(1);
    expect(triggerResolve).toHaveBeenCalledTimes(1);

    await runner.stop();
    expect(runner.isReady()).toBe(false);
    expect(fakeConsumer.disconnect).toHaveBeenCalledTimes(1);
  });

  it('stays immediately ready and never connects to Kafka when SETTLEMENT_TRANSPORT_MODE=pg', async () => {
    const createKafka = vi.fn();
    const runner = new SettlementSignalRunner(
      makeConfig({ SETTLEMENT_TRANSPORT_MODE: 'pg' }),
      { triggerRevalidate: vi.fn(), triggerResolve: vi.fn() },
      { createKafka },
    );

    expect(runner.isReady()).toBe(true);
    await runner.start();
    expect(createKafka).not.toHaveBeenCalled();
    await runner.stop();
  });
});
