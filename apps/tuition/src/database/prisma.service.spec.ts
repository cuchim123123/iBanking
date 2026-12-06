import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TuitionConfig } from '@ibanking/runtime/config';

const { captured } = vi.hoisted(() => ({
  captured: {
    options: undefined as Record<string, unknown> | undefined,
    events: [] as Array<{ level: string; handler: (event: unknown) => void }>,
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
  },
}));

vi.mock('@prisma/client-tuition', () => {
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

function makeConfig(): TuitionConfig {
  return {
    PORT: 3102,
    NODE_ENV: 'test',
    FIXTURE_ADMIN_ENABLED: false,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/tuition',
    DATABASE_TIMEOUT_MS: 5000,
    DATABASE_POOL_MAX: 10,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
    PRISMA_POOL_MAX: 4,
    WORK_POLL_MS: 200,
    WORK_LEASE_MS: 30_000,
    WORK_ATTEMPT_LIMIT: 20,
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
    STUDENT_SYNC_ENABLED: true,
    STUDENT_SYNC_INTERVAL_MS: 300_000,
  };
}

describe('University PrismaService', () => {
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
    expect(parsed.searchParams.get('connection_limit')).toBe('4');
    expect(parsed.searchParams.get('connect_timeout')).toBe('5');
    expect(parsed.searchParams.get('pool_timeout')).toBe('5');
    expect(parsed.searchParams.get('options')).toBe('-c statement_timeout=5000');
    expect(options.transactionOptions).toEqual({ maxWait: 5000, timeout: 5000 });
    expect(captured.events.map((e) => e.level)).toEqual(['warn', 'error']);

    await service.onModuleInit();
    await service.onModuleDestroy();
    expect(captured.connect).toHaveBeenCalledTimes(1);
    expect(captured.disconnect).toHaveBeenCalledTimes(1);
  });
});
