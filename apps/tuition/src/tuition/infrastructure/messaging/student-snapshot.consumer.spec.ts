import { describe, expect, it, vi } from 'vitest';
import { KAFKA_TOPICS, type StudentDomainEvent } from '@ibanking/contracts';
import type { TuitionConfig } from '@ibanking/runtime/config';
import {
  DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
  type KafkaConsumer,
  type KafkaConsumerConfig,
  type KafkaEachMessagePayload,
} from '@ibanking/runtime/kafka';
import type { Postgres } from '@ibanking/runtime/postgres';
import {
  StudentSnapshotConsumer,
  type StudentSnapshotKafkaClientLike,
} from './student-snapshot.consumer';

function makeConfig(overrides: Partial<TuitionConfig> = {}): TuitionConfig {
  return {
    PORT: 3102,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/tuition',
    DATABASE_TIMEOUT_MS: 5000,
    DATABASE_POOL_MAX: 10,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
    PRISMA_POOL_MAX: 5,
    WORK_POLL_MS: 200,
    WORK_LEASE_MS: 5000,
    WORK_ATTEMPT_LIMIT: 5,
    WORK_INQUIRY_MS: 500,
    WORK_MAX_RETRY_AFTER_MS: 60_000,
    PARTNER_BANK_ID: 'ibanking',
    TUITION_CALLBACK_TOKEN: '0'.repeat(32),
    BANK_PARTNER_TOKEN: '0'.repeat(32),
    ADMIN_API_TOKEN: '0'.repeat(32),
    BANKING_BASE_URL: 'http://localhost:3101',
    PARTNER_HTTP_TIMEOUT_MS: 2000,
    TUITION_MAX_WINDOW_SECONDS: 930,
    STUDENT_BASE_URL: 'http://localhost:3103',
    STUDENT_TIMEOUT_MS: 2000,
    KAFKA_BROKERS: 'localhost:9092',
    KAFKA_CLIENT_ID: 'ibanking-tuition-test',
    ...overrides,
  };
}

function makeMessage(value: unknown): KafkaEachMessagePayload {
  return {
    topic: KAFKA_TOPICS.STUDENT_EVENTS,
    partition: 0,
    heartbeat: async () => undefined,
    pause: () => () => undefined,
    message: {
      key: Buffer.from('DEMO001'),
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

describe('StudentSnapshotConsumer', () => {
  it('configures 5s metadata refresh and persists valid student events while ignoring malformed ones', async () => {
    const dbRead = vi.fn<(query: string, values?: unknown[]) => Promise<never[]>>(async () => []);
    const db = { read: dbRead } as unknown as Postgres;

    let capturedConsumerConfig: KafkaConsumerConfig | undefined;
    let eachMessage: ((payload: KafkaEachMessagePayload) => Promise<void>) | undefined;
    const subscribedTopics: string[] = [];

    const fakeConsumer = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      subscribe: vi.fn(async (spec: { topics?: Array<string | RegExp> }) => {
        for (const topic of spec.topics ?? []) {
          subscribedTopics.push(String(topic));
        }
      }),
      run: vi.fn(
        async (runCfg: { eachMessage?: (payload: KafkaEachMessagePayload) => Promise<void> }) => {
          eachMessage = runCfg.eachMessage;
        },
      ),
    } as unknown as KafkaConsumer;

    const kafkaClient: StudentSnapshotKafkaClientLike = {
      consumer: vi.fn((config) => {
        capturedConsumerConfig = config;
        return fakeConsumer;
      }),
    };

    const consumer = new StudentSnapshotConsumer(makeConfig(), db, {
      createKafka: () => kafkaClient,
    });
    consumer.onApplicationBootstrap();
    await vi.waitFor(() => expect(eachMessage).toBeDefined());

    expect(capturedConsumerConfig?.kafkaJS?.groupId).toBe('tuition-student-snapshot-v1');
    expect(capturedConsumerConfig?.kafkaJS?.fromBeginning).toBe(true);
    expect(capturedConsumerConfig?.kafkaJS?.allowAutoTopicCreation).toBe(false);
    expect(capturedConsumerConfig?.kafkaJS?.metadataMaxAge).toBe(
      DEFAULT_CONSUMER_METADATA_MAX_AGE_MS,
    );
    expect(subscribedTopics).toEqual([KAFKA_TOPICS.STUDENT_EVENTS]);

    await eachMessage!(makeMessage('not-json'));
    await eachMessage!(makeMessage({ wrong: 'shape' }));
    expect(dbRead).not.toHaveBeenCalled();

    const event: StudentDomainEvent = {
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      eventType: 'student.profile-updated.v1',
      aggregateType: 'Student',
      aggregateId: 'DEMO001',
      aggregateVersion: 2,
      occurredAtUs: '2026-11-16T08:00:00.000000Z',
      payload: {
        mssv: 'DEMO001',
        fullName: 'Updated Name',
        faculty: 'Computer Science',
        enrollmentStatus: 'ACTIVE',
        studentVersion: 2,
        updatedAt: '2026-11-16T08:00:00.000000Z',
      },
    };
    await eachMessage!(makeMessage(event));
    expect(dbRead).toHaveBeenCalledTimes(1);
    expect(dbRead.mock.calls[0]?.[1]).toEqual([
      'DEMO001',
      'Updated Name',
      'Computer Science',
      'ACTIVE',
      2,
      '2026-11-16T08:00:00.000000Z',
    ]);

    await consumer.onApplicationShutdown();
  });
});
