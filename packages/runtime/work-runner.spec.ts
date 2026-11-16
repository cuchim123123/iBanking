import { describe, expect, it, vi } from 'vitest';
import type { WorkerServiceConfig } from './config';
import type { Postgres } from './postgres';
import { RetryLater } from './retry-after';
import { WorkRunner, computeNextAttemptDelayMs, type WorkItem } from './work-runner';

const config: WorkerServiceConfig = {
  PORT: 3101,
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  DATABASE_TIMEOUT_MS: 2000,
  DATABASE_POOL_MAX: 10,
  DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
  PRISMA_POOL_MAX: 5,
  PARTNER_BANK_ID: 'BANK_TDTU',
  BANK_PARTNER_TOKEN: 'test-bank-partner-token-long-enough',
  TUITION_CALLBACK_TOKEN: 'test-callback-token-long-enough',
  WORK_POLL_MS: 100,
  WORK_LEASE_MS: 30000,
  WORK_ATTEMPT_LIMIT: 3,
  WORK_INQUIRY_MS: 400,
  WORK_MAX_RETRY_AFTER_MS: 1500,
};

describe('WorkRunner', () => {
  it('computes exponential backoff with jitter and clamped Retry-After hints', () => {
    expect(computeNextAttemptDelayMs('waiting', 2, 0, config, 0)).toBe(400);
    expect(computeNextAttemptDelayMs({ retryAfterMs: 900 }, 1, 900, config, 0)).toBe(900);
    expect(computeNextAttemptDelayMs('error', 2, 5000, config, 0)).toBe(1500);
    expect(computeNextAttemptDelayMs('error', 2, 0, config, 0.5)).toBe(450);
  });

  it('uses static table SQL without template interpolation and marks succeeded work DONE', async () => {
    const item: WorkItem = {
      id: 'work-1',
      payment_id: 'pay-1',
      operation: 'REVALIDATE',
      attempts: 0,
    };
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const db = {
      async read(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        if (queries.length === 1) return [item];
        return [{ id: item.id }];
      },
    } as unknown as Postgres;

    const runner = new WorkRunner(db, config, 'outbox', ['REVALIDATE'], async () => 'done');
    await expect(runner.processNext()).resolves.toBe(true);

    expect(queries[0]?.sql).toContain('FROM outbox');
    expect(queries[1]?.sql).toContain('UPDATE outbox SET');
    expect(queries[1]?.params?.slice(2, 4)).toEqual(['DONE', 0]);
  });

  it('respects RetryLater hints and transitions exhausted items to STALLED on the final attempt', async () => {
    const item: WorkItem = {
      id: 'work-2',
      payment_id: 'pay-2',
      operation: 'CALLBACK',
      attempts: 2,
    };
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const db = {
      async read(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        if (queries.length === 1) return [item];
        return [{ id: item.id }];
      },
    } as unknown as Postgres;

    const runner = new WorkRunner(db, config, 'work', ['CALLBACK'], async () => {
      throw new RetryLater(1200);
    });
    const errorSpy = vi
      .spyOn((runner as unknown as { logger: { error: () => void } }).logger, 'error')
      .mockImplementation(() => undefined);

    await expect(runner.processNext()).resolves.toBe(true);

    expect(queries[0]?.sql).toContain('FROM work');
    expect(queries[1]?.sql).toContain('UPDATE work SET');
    expect(queries[1]?.params?.[2]).toBe('STALLED');
    expect(queries[1]?.params?.[3]).toBe(3);
    expect(queries[1]?.params?.[4]).toBe(1200);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it('returns false without mutating when no work item is claimable', async () => {
    const read = vi.fn(async () => []);
    const runner = new WorkRunner(
      { read } as unknown as Postgres,
      config,
      'outbox',
      ['RECEIPT'],
      async () => 'done',
    );

    await expect(runner.processNext()).resolves.toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('uses static otp_outbox SQL and supports serialized immediate trigger wakeups', async () => {
    const item: WorkItem = {
      id: 'otp-work-1',
      payment_id: 'pay-otp-1',
      operation: 'OTP_EMAIL',
      attempts: 0,
    };
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const db = {
      async read(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        if (queries.length === 1) return [item];
        if (queries.length === 2) return [{ id: item.id }];
        return [];
      },
    } as unknown as Postgres;

    const runner = new WorkRunner(db, config, 'otp_outbox', ['OTP_EMAIL'], async () => 'done');
    runner.trigger();
    await runner.beforeApplicationShutdown();

    expect(queries[0]?.sql).toContain('FROM otp_outbox');
    expect(queries[1]?.sql).toContain('UPDATE otp_outbox SET');
    expect(queries[1]?.sql).toContain('encrypted_otp = CASE WHEN');
    expect(queries[1]?.params?.slice(2, 4)).toEqual(['DONE', 0]);
  });
});
