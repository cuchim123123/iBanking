import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TuitionConfig } from '@ibanking/runtime/config';
import type { ReconcileStudentSnapshotsHandler } from '../../application/commands';
import { StudentSnapshotReconcilerRunner } from './student-snapshot-reconciler.runner';

function buildConfig(overrides: Partial<TuitionConfig> = {}): TuitionConfig {
  return {
    STUDENT_SYNC_ENABLED: true,
    STUDENT_SYNC_INTERVAL_MS: 300_000,
    ...overrides,
  } as TuitionConfig;
}

describe('StudentSnapshotReconcilerRunner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not start initial or periodic reconciliation when STUDENT_SYNC_ENABLED is false', () => {
    const execute = vi.fn();
    const runner = new StudentSnapshotReconcilerRunner(
      buildConfig({ STUDENT_SYNC_ENABLED: false }),
      { execute } as unknown as ReconcileStudentSnapshotsHandler,
    );

    runner.onApplicationBootstrap();
    vi.advanceTimersByTime(600_000);
    expect(execute).not.toHaveBeenCalled();
  });

  it('performs full catch-up first, tracks watermark overlap on success, and tolerates transient outages', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'reconciled', fetched: 3, applied: 3, staleSkipped: 0 })
      .mockResolvedValueOnce({ kind: 'student_service_unavailable' })
      .mockResolvedValueOnce({ kind: 'reconciled', fetched: 1, applied: 1, staleSkipped: 0 });
    const runner = new StudentSnapshotReconcilerRunner(
      buildConfig({ STUDENT_SYNC_INTERVAL_MS: 60_000 }),
      { execute } as unknown as ReconcileStudentSnapshotsHandler,
    );

    await runner.runOnce();
    expect(execute.mock.calls[0]?.[0]).toEqual({ updatedAfter: undefined });

    // Second run encounters unavailable Student service: watermark stays at 09:59:00.000Z (10:00:00 - 60s overlap).
    vi.setSystemTime(new Date('2026-11-16T10:05:00.000Z'));
    await runner.runOnce();
    expect(execute.mock.calls[1]?.[0]).toEqual({
      updatedAfter: '2026-11-16T09:59:00.000Z',
    });

    // Third run still uses previous successful watermark because run #2 failed.
    vi.setSystemTime(new Date('2026-11-16T10:10:00.000Z'));
    await runner.runOnce();
    expect(execute.mock.calls[2]?.[0]).toEqual({
      updatedAfter: '2026-11-16T09:59:00.000Z',
    });
  });

  it('coalesces overlapping runOnce invocations', async () => {
    let resolveRun!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveRun = resolve;
    });
    const execute = vi.fn(async () => {
      await gate;
      return { kind: 'reconciled' as const, fetched: 0, applied: 0, staleSkipped: 0 };
    });
    const runner = new StudentSnapshotReconcilerRunner(buildConfig(), {
      execute,
    } as unknown as ReconcileStudentSnapshotsHandler);

    const p1 = runner.runOnce();
    const p2 = runner.runOnce();
    expect(execute).toHaveBeenCalledTimes(1);
    resolveRun();
    await Promise.all([p1, p2]);
  });
});
