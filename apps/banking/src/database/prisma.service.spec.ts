import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BankingConfig } from '@ibanking/runtime/config';

const { captured } = vi.hoisted(() => ({
  captured: {
    options: undefined as Record<string, unknown> | undefined,
    events: [] as Array<{ level: string; handler: (event: unknown) => void }>,
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
  },
}));

vi.mock('@prisma/client-banking', () => {
  class FakePrismaClient {
    $connect = captured.connect;
    $disconnect = captured.disconnect;
    constructor(options: Record<string, unknown>) {
      captured.options = options;
    }
    $on(level: string, handler: (event: unknown) => void) {
      captured.events.push({ level, handler });
    }
  }
  return { PrismaClient: FakePrismaClient };
});

import { PrismaService } from './prisma.service';

function makeConfig(): BankingConfig {
  return {
    PORT: 3101,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/banking',
    MONGO_READ_URI: 'mongodb://localhost:27017/banking_read?replicaSet=rs0',
    MONGO_READ_DB_NAME: 'banking_read',
    DATABASE_TIMEOUT_MS: 6500,
    DATABASE_POOL_MAX: 10,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
    PRISMA_POOL_MAX: 6,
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

describe('Banking PrismaService', () => {
  afterEach(() => {
    captured.options = undefined;
    captured.events.length = 0;
    captured.connect.mockClear();
    captured.disconnect.mockClear();
  });

  it('configures pooled URL params, interactive transaction timeouts, and warn/error listeners', async () => {
    const service = new PrismaService(makeConfig());
    const options = captured.options as {
      datasources: { db: { url: string } };
      transactionOptions: { maxWait: number; timeout: number };
    };
    const parsed = new URL(options.datasources.db.url);
    expect(parsed.searchParams.get('connection_limit')).toBe('6');
    expect(parsed.searchParams.get('connect_timeout')).toBe('7');
    expect(parsed.searchParams.get('pool_timeout')).toBe('7');
    expect(parsed.searchParams.get('options')).toBe('-c statement_timeout=6500');
    expect(options.transactionOptions).toEqual({ maxWait: 6500, timeout: 6500 });
    expect(captured.events.map((e) => e.level)).toEqual(['warn', 'error']);

    await service.onModuleInit();
    await service.onModuleDestroy();
    expect(captured.connect).toHaveBeenCalledTimes(1);
    expect(captured.disconnect).toHaveBeenCalledTimes(1);
  });
});
