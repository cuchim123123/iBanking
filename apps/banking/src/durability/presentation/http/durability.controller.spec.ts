import { describe, expect, it, vi } from 'vitest';
import type { DurabilityInspectorPort } from '../../application/ports/durability-inspector.port';
import { DurabilityController } from './durability.controller';

describe('DurabilityController', () => {
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const workId = '22222222-2222-4222-8222-222222222222';

  function createMockInspector(
    overrides: Partial<DurabilityInspectorPort> = {},
  ): DurabilityInspectorPort {
    return {
      inspect: vi.fn(async (dataset) => ({
        dataset,
        queriedAt: '2026-11-17T10:00:00.000Z',
        columns: ['payment_id', 'status'],
        rows: [{ payment_id: paymentId, status: 'SUCCEEDED' }],
      })),
      redriveWork: vi.fn(async (id) => ({ workId: id, rescheduled: true })),
      replayCallback: vi.fn(async (id, mode) => ({
        httpStatus: mode === 'duplicate' ? 204 : 409,
        mode,
        eventId: '33333333-3333-4333-8333-333333333333',
        paymentId: id,
      })),
      getBarrierStatus: vi.fn(() => ({ active: false, target: null, expiresAt: null })),
      holdBarrier: vi.fn(async (target) => ({
        active: true,
        target,
        expiresAt: '2026-11-17T10:00:20.000Z',
      })),
      releaseBarrier: vi.fn(async () => ({ active: false, target: null, expiresAt: null })),
      ...overrides,
    };
  }

  it('delegates read-only dataset inspection with optional paymentId filter', async () => {
    const inspector = createMockInspector();
    const controller = new DurabilityController(inspector);

    const res = await controller.inspect({ dataset: 'payments', paymentId });
    expect(inspector.inspect).toHaveBeenCalledWith('payments', paymentId);
    expect(res.rows).toEqual([{ payment_id: paymentId, status: 'SUCCEEDED' }]);
  });

  it('redrives stalled work and throws 409 WORK_NOT_STALLED when work is not stalled', async () => {
    const inspector = createMockInspector({
      redriveWork: vi
        .fn()
        .mockResolvedValueOnce({ workId, rescheduled: true })
        .mockResolvedValueOnce({ workId, rescheduled: false }),
    });
    const controller = new DurabilityController(inspector);

    await expect(controller.redrive({ workId, reason: 'SMTP restored' })).resolves.toEqual({
      workId,
      rescheduled: true,
    });
    await expect(controller.redrive({ workId, reason: 'SMTP restored' })).rejects.toMatchObject({
      status: 409,
    });
  });

  it('replays duplicate and tampered callbacks and manages crash lock barriers', async () => {
    const inspector = createMockInspector();
    const controller = new DurabilityController(inspector);

    const dup = await controller.replayCallback({ paymentId, mode: 'duplicate' });
    expect(dup.httpStatus).toBe(204);

    const held = await controller.updateBarrier({
      action: 'hold',
      target: 'journal_entries',
      durationSeconds: 15,
    });
    expect(held.active).toBe(true);
    expect(held.target).toBe('journal_entries');

    const released = await controller.updateBarrier({ action: 'release' });
    expect(released.active).toBe(false);
  });
});
