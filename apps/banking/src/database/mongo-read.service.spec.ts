import { describe, expect, it, vi } from 'vitest';
import type { BankingConfig } from '@ibanking/runtime/config';
import { Long } from 'mongodb';
import {
  bsonLongToBigInt,
  bsonLongToString,
  MONGO_COLLECTIONS,
  MongoReadService,
  toBsonLong,
  type MongoClientLike,
} from './mongo-read.service';

function makeConfig(mongoUri: string | undefined): BankingConfig {
  return {
    PORT: 3101,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/banking',
    MONGO_READ_URI: mongoUri,
    MONGO_READ_DB_NAME: 'banking_read',
    DATABASE_TIMEOUT_MS: 5000,
    DATABASE_POOL_MAX: 10,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
    PRISMA_POOL_MAX: 6,
    WORK_POLL_MS: 200,
    WORK_SWEEP_MS: 5000,
    WORK_LEASE_MS: 5000,
    WORK_ATTEMPT_LIMIT: 5,
    WORK_INQUIRY_MS: 500,
    WORK_MAX_RETRY_AFTER_MS: 60_000,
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
    KAFKA_CLIENT_ID: 'ibanking-test',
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

describe('MongoReadService', () => {
  it('stays unconfigured when MONGO_READ_URI is omitted', async () => {
    const service = new MongoReadService(makeConfig(undefined));
    expect(service.isConfigured()).toBe(false);
    await expect(service.ping()).rejects.toThrow('MONGO_READ_URI is not configured');
    await expect(service.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('connects, creates consolidated indexes, runs majority-concern transactions, and shuts down cleanly', async () => {
    const createdIndexes: Array<{ collection: string; name?: string }> = [];
    const commands: unknown[] = [];

    const fakeDb = {
      collection(name: string) {
        return {
          createIndex: vi.fn(async (_spec: unknown, options?: { name?: string }) => {
            createdIndexes.push({ collection: name, name: options?.name });
            return options?.name ?? 'idx';
          }),
        };
      },
      command: vi.fn(async (cmd: unknown) => {
        commands.push(cmd);
        return { ok: 1 };
      }),
    };

    const endSession = vi.fn(async () => undefined);
    const fakeSession = {
      withTransaction: vi.fn(async (fn: () => Promise<unknown>) => fn()),
      endSession,
    };

    const fakeClient: MongoClientLike = {
      connect: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      db: vi.fn(() => fakeDb as unknown as ReturnType<MongoClientLike['db']>),
      startSession: vi.fn(
        () => fakeSession as unknown as ReturnType<MongoClientLike['startSession']>,
      ),
    };

    const service = new MongoReadService(
      makeConfig('mongodb://localhost:27017/banking_read?replicaSet=rs0'),
      () => fakeClient,
    );

    expect(service.isConfigured()).toBe(true);
    await service.ping();
    expect(commands).toEqual([{ ping: 1 }]);

    const result = await service.withTransaction(async (_session, db) => {
      expect(db).toBe(fakeDb);
      return 'committed';
    });
    expect(result).toBe('committed');
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(
      createdIndexes.filter((idx) => idx.collection === MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES),
    ).toHaveLength(5);
    expect(new Set(createdIndexes.map((idx) => idx.collection))).toEqual(
      new Set(Object.values(MONGO_COLLECTIONS)),
    );

    await service.onApplicationShutdown();
    expect(fakeClient.close).toHaveBeenCalledTimes(1);
  });

  it('converts integer VND and sequence numbers cleanly via BSON Long without float precision loss', () => {
    const largeVnd = '9007199254740993';
    const longValue = toBsonLong(largeVnd);
    expect(longValue).toBeInstanceOf(Long);
    expect(bsonLongToString(longValue)).toBe(largeVnd);
    expect(bsonLongToBigInt(longValue)).toBe(9007199254740993n);
  });
});
