import { describe, expect, it, vi } from 'vitest';
import type { BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { ProjectorModule } from './projector.module';
import { WorkerHealthController } from './worker-health.controller';

const config: BankingConfig = {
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

describe('ProjectorModule read-only DB ownership', () => {
  it('registers RuntimeModule without the Write-DB Postgres provider', () => {
    const spy = vi.spyOn(RuntimeModule, 'register');
    const dynamicModule = ProjectorModule.register(config);

    expect(dynamicModule.imports).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith(config, { includeDatabase: false });
    expect((dynamicModule.imports?.[0] as { exports?: unknown[] })?.exports).not.toContain(
      Postgres,
    );
    spy.mockRestore();
  });

  it('allows WorkerHealthController readiness checks without a Write-DB Postgres injection', async () => {
    const pingReadDb = vi.fn(async () => undefined);
    const controller = new WorkerHealthController(undefined, () => true, pingReadDb);

    await expect(controller.ready()).resolves.toEqual({ ok: true, ready: true });
    expect(pingReadDb).toHaveBeenCalledTimes(1);
  });
});
