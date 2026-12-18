import { describe, expect, it, vi } from 'vitest';
import { DomainInvariantViolation } from '../../../domain/domain-error';
import { TuitionObligation } from '../../../domain/tuition-obligation';
import { SetStudentObligationCommand } from './set-student-obligation.command';
import { SetStudentObligationHandler } from './set-student-obligation.handler';

const expected = { obligationId: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5', version: '1' };

describe('SetStudentObligationHandler', () => {
  it('validates student profile via directory, syncs snapshot, and revises open TuitionObligation in UoW', async () => {
    const syncStudentSnapshots = vi.fn().mockResolvedValue(true);
    const openObligation = TuitionObligation.create({
      id: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
      studentId: 'DEMO001',
      amount: '800000',
      version: '1',
      status: 'OPEN',
    });
    const updateObligation = vi.fn().mockResolvedValue(undefined);

    const handler = new SetStudentObligationHandler(
      {
        inObligationTransaction: vi.fn(async (work) =>
          work({
            lockStudentSnapshot: async () => ({
              mssv: 'DEMO001',
              fullName: 'Demo Student',
              faculty: 'Software Engineering',
              enrollmentStatus: 'ACTIVE',
            }),
            lockObligation: async () => ({ obligation: openObligation, tuitionVersion: 1n }),
            deleteObligation: vi.fn(),
            insertObligation: vi.fn(),
            updateObligation,
          }),
        ),
      },
      { syncStudentSnapshots },
      {
        findByMssv: vi.fn().mockResolvedValue({
          kind: 'found',
          profile: {
            mssv: 'DEMO001',
            fullName: 'Demo Student',
            faculty: 'Software Engineering',
            enrollmentStatus: 'ACTIVE',
            studentVersion: 1,
            updatedAt: '2026-11-16T01:00:00.000000Z',
          },
        }),
      },
      () => expected.obligationId,
    );

    const result = await handler.execute(
      new SetStudentObligationCommand({ mssv: 'demo001', amountVnd: '950000', expected }),
    );
    expect(result.kind).toBe('updated');
    expect(openObligation.amountVnd).toBe('950000');
    expect(openObligation.version).toBe('2');
    expect(syncStudentSnapshots).toHaveBeenCalledTimes(1);
    expect(updateObligation).toHaveBeenCalledWith(openObligation, 2n);

    await expect(
      handler.execute(
        new SetStudentObligationCommand({ mssv: 'demo001', amountVnd: '990000', expected }),
      ),
    ).resolves.toEqual({ kind: 'obligation_conflict' });
    expect(updateObligation).toHaveBeenCalledTimes(1);
  });

  it('rejects non-positive tuition values before calling student directory or persistence', async () => {
    const findByMssv = vi.fn();
    const inObligationTransaction = vi.fn();
    const handler = new SetStudentObligationHandler(
      {
        inObligationTransaction,
      },
      { syncStudentSnapshots: vi.fn() },
      { findByMssv },
      () => expected.obligationId,
    );

    await expect(
      handler.execute(
        new SetStudentObligationCommand({ mssv: 'DEMO001', amountVnd: '0', expected: null }),
      ),
    ).rejects.toBeInstanceOf(DomainInvariantViolation);
    expect(findByMssv).not.toHaveBeenCalled();
    expect(inObligationTransaction).not.toHaveBeenCalled();
  });

  it('returns student_service_unavailable when Student service is down and no local snapshot exists', async () => {
    const handler = new SetStudentObligationHandler(
      {
        inObligationTransaction: vi.fn(async (work) =>
          work({
            lockStudentSnapshot: async () => null,
            lockObligation: vi.fn(),
            deleteObligation: vi.fn(),
            insertObligation: vi.fn(),
            updateObligation: vi.fn(),
          }),
        ),
      },
      { syncStudentSnapshots: vi.fn() },
      { findByMssv: vi.fn().mockResolvedValue({ kind: 'unavailable' }) },
      () => expected.obligationId,
    );

    const result = await handler.execute(
      new SetStudentObligationCommand({ mssv: 'NEWSTU1', amountVnd: '800000', expected: null }),
    );
    expect(result).toEqual({ kind: 'student_service_unavailable' });
  });
});
