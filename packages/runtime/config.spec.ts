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

  it('loads account service config with defaults', () => {
    const config = loadConfig('account', {
      DATABASE_URL: 'postgresql://account_user:account_password@localhost:5432/account_db',
    });
    expect(config.GRPC_PORT).toBe(50051);
    expect(config.GRPC_HOST).toBe('0.0.0.0');
    expect(config.HTTP_PORT).toBe(3101);
  });

  it('loads payment service config with defaults', () => {
    const config = loadConfig('payment', {
      PORT: '3101',
      PARTNER_BANK_ID: 'ibanking',
      TUITION_CALLBACK_TOKEN: '0'.repeat(32),
      WORK_POLL_MS: '200',
      WORK_LEASE_MS: '30000',
      WORK_ATTEMPT_LIMIT: '20',
      WORK_INQUIRY_MS: '500',
      BANK_PARTNER_TOKEN: '0'.repeat(32),
      DATABASE_URL: 'postgresql://payment_user:payment_password@localhost:5432/payment_db',
      DATABASE_TIMEOUT_MS: '5000',
    });
    expect(config.HTTP_PORT).toBe(3101);
    expect(config.GRPC_PORT).toBe(50053);
    expect(config.SAGA_POLL_INTERVAL_MS).toBe(500);
    expect(config.ACCOUNT_SERVICE_GRPC).toBe('localhost:50051');
    expect(config.VERIFICATION_SERVICE_GRPC).toBe('localhost:50052');
    expect(config.LEDGER_SERVICE_GRPC).toBe('localhost:50054');
  });

  it('loads reconciliation service config with defaults', () => {
    const config = loadConfig('reconciliation', {
      DATABASE_URL:
        'postgresql://reconciliation_user:reconciliation_password@localhost:5432/reconciliation_db',
    });
    expect(config.HTTP_PORT).toBe(3107);
    expect(config.PAYMENT_SERVICE_GRPC).toBe('localhost:50053');
    expect(config.ACCOUNT_SERVICE_GRPC).toBe('localhost:50051');
    expect(config.LEDGER_SERVICE_GRPC).toBe('localhost:50054');
    expect(config.ACCOUNTING_LAG_THRESHOLD_SECONDS).toBe(60);
    expect(config.ORPHAN_HOLD_THRESHOLD_MINUTES).toBe(20);
  });
});
