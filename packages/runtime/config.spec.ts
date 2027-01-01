import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const baseTuitionEnv: NodeJS.ProcessEnv = {
  PORT: '3102',
  PARTNER_BANK_ID: 'ibanking',
  TUITION_CALLBACK_TOKEN: '0'.repeat(32),
  WORK_POLL_MS: '200',
  WORK_LEASE_MS: '30000',
  WORK_ATTEMPT_LIMIT: '20',
  WORK_INQUIRY_MS: '500',
  BANK_PARTNER_TOKEN: '0'.repeat(32),
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/tuition',
  DATABASE_TIMEOUT_MS: '5000',
  BANKING_BASE_URL: 'http://localhost:3101',
  PARTNER_HTTP_TIMEOUT_MS: '2000',
  TUITION_MAX_WINDOW_SECONDS: '930',
  STUDENT_BASE_URL: 'http://localhost:3103',
  STUDENT_TIMEOUT_MS: '2000',
};

const testSecret = 'test-secret-key-at-least-32-characters-long';

describe('Runtime pool config validation', () => {
  it('applies bounded connection pool defaults when env vars are omitted', () => {
    const config = loadConfig('tuition', baseTuitionEnv);
    expect(config.DATABASE_POOL_MAX).toBe(10);
    expect(config.DATABASE_POOL_IDLE_TIMEOUT_MS).toBe(30_000);
    expect(config.PRISMA_POOL_MAX).toBe(5);
  });

  it('rejects out-of-range connection pool settings', () => {
    expect(() => loadConfig('tuition', { ...baseTuitionEnv, DATABASE_POOL_MAX: '0' })).toThrow(
      /DATABASE_POOL_MAX/,
    );
    expect(() => loadConfig('tuition', { ...baseTuitionEnv, PRISMA_POOL_MAX: '101' })).toThrow(
      /PRISMA_POOL_MAX/,
    );
  });

  it('loads independent student service config without worker or tuition tokens', () => {
    const config = loadConfig('student', {
      PORT: '3103',
      PARTNER_BANK_ID: 'ibanking',
      BANK_PARTNER_TOKEN: '0'.repeat(32),
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/student',
      DATABASE_TIMEOUT_MS: '5000',
    });
    expect(config.PORT).toBe(3103);
    expect(config.DATABASE_POOL_MAX).toBe(10);
  });

  it('loads account service config with defaults, Redis config, and optional ADMIN_API_TOKEN', () => {
    const config = loadConfig('account', {
      DATABASE_URL: 'postgresql://account_user:account_password@localhost:5432/account_db',
      REDIS_URL: 'redis://account_svc:pass@127.0.0.1:6379',
      JWT_SECRET: testSecret,
    });
    expect(config.GRPC_PORT).toBe(50051);
    expect(config.GRPC_HOST).toBe('0.0.0.0');
    expect(config.HTTP_PORT).toBe(3105);
    expect(config.ADMIN_API_TOKEN).toBeUndefined();
    expect(config.REDIS_COMMAND_TIMEOUT_MS).toBe(1500);
    expect(config.LOGIN_RATE_LIMIT_MAX_ATTEMPTS).toBe(10);
  });

  it('fails fast when required secrets or REDIS_URL are omitted on microservices', () => {
    expect(() =>
      loadConfig('account', {
        DATABASE_URL: 'postgresql://account_user:account_password@localhost:5432/account_db',
        REDIS_URL: 'redis://account_svc:pass@127.0.0.1:6379',
      }),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      loadConfig('verification', {
        DATABASE_URL:
          'postgresql://verification_user:verification_password@localhost:5432/verification_db',
      }),
    ).toThrow(/OTP_HMAC_KEY/);

    expect(() =>
      loadConfig('verification', {
        DATABASE_URL:
          'postgresql://verification_user:verification_password@localhost:5432/verification_db',
        OTP_HMAC_KEY: testSecret,
      }),
    ).toThrow(/REDIS_URL/);

    expect(() =>
      loadConfig('reconciliation', {
        DATABASE_URL:
          'postgresql://reconciliation_user:reconciliation_password@localhost:5432/reconciliation_db',
      }),
    ).toThrow(/BANK_PARTNER_TOKEN/);
  });

  it('loads payment service config with defaults and Redis settings', () => {
    const config = loadConfig('payment', {
      PORT: '3101',
      PARTNER_BANK_ID: 'ibanking',
      TUITION_CALLBACK_TOKEN: '0'.repeat(32),
      WORK_POLL_MS: '200',
      WORK_LEASE_MS: '30000',
      WORK_ATTEMPT_LIMIT: '20',
      WORK_INQUIRY_MS: '500',
      BANK_PARTNER_TOKEN: '0'.repeat(32),
      JWT_SECRET: testSecret,
      OTP_HMAC_KEY: testSecret,
      DATABASE_URL: 'postgresql://payment_user:payment_password@localhost:5432/payment_db',
      REDIS_URL: 'redis://payment_svc:pass@127.0.0.1:6379',
      DATABASE_TIMEOUT_MS: '5000',
    });
    expect(config.HTTP_PORT).toBe(3101);
    expect(config.GRPC_PORT).toBe(50053);
    expect(config.SAGA_POLL_INTERVAL_MS).toBe(2000);
    expect(config.SAGA_WORKER_CONCURRENCY).toBe(8);
    expect(config.SAGA_UNIVERSITY_CONCURRENCY).toBe(4);
    expect(config.SAGA_LEASE_SECONDS).toBe(30);
    expect(config.PAYMENT_VERIFY_LEASE_MS).toBe(10_000);
    expect(config.TUITION_MAX_CONNECTIONS).toBe(16);
    expect(config.OUTBOX_RETENTION_HOURS).toBe(24);
    expect(config.ACCOUNT_SERVICE_GRPC).toBe('localhost:50051');
    expect(config.VERIFICATION_SERVICE_GRPC).toBe('localhost:50052');
    expect(config.LEDGER_SERVICE_GRPC).toBe('localhost:50054');
    expect(config.REDIS_MAX_RETRIES_PER_REQUEST).toBe(1);
    expect(config.OTP_TTL_SECONDS).toBe(300);
  });

  it('parses SSE_ENABLED boolean strings accurately in history-projection config', () => {
    const disabled = loadConfig('history-projection', {
      JWT_SECRET: testSecret,
      SSE_ENABLED: 'false',
    });
    expect(disabled.SSE_ENABLED).toBe(false);

    const enabled = loadConfig('history-projection', {
      JWT_SECRET: testSecret,
      SSE_ENABLED: 'true',
    });
    expect(enabled.SSE_ENABLED).toBe(true);
  });

  it('loads reconciliation service config with defaults', () => {
    const config = loadConfig('reconciliation', {
      DATABASE_URL:
        'postgresql://reconciliation_user:reconciliation_password@localhost:5432/reconciliation_db',
      BANK_PARTNER_TOKEN: testSecret,
    });
    expect(config.HTTP_PORT).toBe(3107);
    expect(config.PAYMENT_SERVICE_GRPC).toBe('localhost:50053');
    expect(config.ACCOUNT_SERVICE_GRPC).toBe('localhost:50051');
    expect(config.LEDGER_SERVICE_GRPC).toBe('localhost:50054');
    expect(config.ACCOUNTING_LAG_THRESHOLD_SECONDS).toBe(60);
    expect(config.ORPHAN_HOLD_THRESHOLD_MINUTES).toBe(20);
    expect(config.ADMIN_API_TOKEN).toBeUndefined();
  });
});
