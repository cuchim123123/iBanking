import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceConfig } from './config';
import { runOperations } from './operations-cli';

const config: ServiceConfig = {
  PORT: 3102,
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/university',
  DATABASE_TIMEOUT_MS: 2000,
  PARTNER_BANK_ID: 'BANK_TDTU',
  BANK_PARTNER_TOKEN: 'test-bank-partner-token-long-enough',
  UNIVERSITY_CALLBACK_TOKEN: 'test-callback-token-long-enough',
  WORK_POLL_MS: 100,
  WORK_LEASE_MS: 30000,
  WORK_ATTEMPT_LIMIT: 5,
  WORK_INQUIRY_MS: 300,
  WORK_MAX_RETRY_AFTER_MS: 1500,
};

describe('runOperations CLI argument guard', () => {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
  });

  it('rejects unknown commands and reconcile on non-banking services before booting Nest', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    process.argv = ['node', 'ops.js', 'reconcile', 'operator-1'];
    await runOperations(config, 'work');

    expect(process.exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith('Use status, redrive <work-id> <actor> <reason>');
  });

  it('rejects invalid UUID arguments cleanly for redrive', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    process.argv = ['node', 'ops.js', 'redrive', 'not-a-uuid', 'operator-1', 'reason'];
    await runOperations(config, 'outbox', () => ({
      status: async () => ({}),
      reconcile: async () => ({}),
    }));

    expect(process.exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Use status, redrive <work-id> <actor> <reason>, or reconcile <actor> [cursor]',
    );
  });
});
