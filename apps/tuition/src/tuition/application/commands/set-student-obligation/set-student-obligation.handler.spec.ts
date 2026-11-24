import { describe, expect, it, vi } from 'vitest';
import { DomainInvariantViolation } from '../../../domain/domain-error';
import { TuitionObligation } from '../../../domain/tuition-obligation';
import { SetStudentObligationCommand } from './set-student-obligation.command';
import { SetStudentObligationHandler } from './set-student-obligation.handler';

describe('SetStudentObligationHandler', () => {
  it('validates student profile via directory, syncs snapshot, and revises open TuitionObligation in UoW', async () => {
    const syncStudentSnapshot = vi.fn().mockResolvedValue(true);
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
        syncStudentSnapshot,
        syncStudentSnapshots: vi.fn(),
        deleteStudent: vi.fn(),
        clearAllStudents: vi.fn(),
        deleteObligation: vi.fn(),
        inObligationTransaction: vi.fn(async (work) =>
          work({
            lockStudentSnapshot: async () => ({
              mssv: 'DEMO001',
              fullName: 'Demo Student',
              faculty: 'Software Engineering',
              enrollmentStatus: 'ACTIVE',
            }),
            findLockedObligations: async () => [{ obligation: openObligation, tuitionVersion: 1 }],
            insertObligation: vi.fn(),
            updateObligation,
          }),
        ),
      },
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
        listAll: vi.fn(),
      },
    );

    const result = await handler.execute(
      new SetStudentObligationCommand({ mssv: 'demo001', amountVnd: '950000' }),
    );
    expect(result.kind).toBe('updated');
    expect(openObligation.amountVnd).toBe('950000');
    expect(openObligation.version).toBe('2');
    expect(syncStudentSnapshot).toHaveBeenCalledTimes(1);
    expect(updateObligation).toHaveBeenCalledWith(openObligation, 2);
  });

  it('rejects non-positive tuition values before calling student directory or persistence', async () => {
    const findByMssv = vi.fn();
    const inObligationTransaction = vi.fn();
    const handler = new SetStudentObligationHandler(
      {
        syncStudentSnapshot: vi.fn(),
        syncStudentSnapshots: vi.fn(),
        deleteStudent: vi.fn(),
        clearAllStudents: vi.fn(),
        deleteObligation: vi.fn(),
        inObligationTransaction,
      },
      { findByMssv, listAll: vi.fn() },
    );

    await expect(
      handler.execute(new SetStudentObligationCommand({ mssv: 'DEMO001', amountVnd: '0' })),
    ).rejects.toBeInstanceOf(DomainInvariantViolation);
    expect(findByMssv).not.toHaveBeenCalled();
    expect(inObligationTransaction).not.toHaveBeenCalled();
  });

  it('returns student_service_unavailable when Student service is down and no local snapshot exists', async () => {
    const handler = new SetStudentObligationHandler(
      {
        syncStudentSnapshot: vi.fn(),
        syncStudentSnapshots: vi.fn(),
        deleteStudent: vi.fn(),
        clearAllStudents: vi.fn(),
        deleteObligation: vi.fn(),
        inObligationTransaction: vi.fn(async (work) =>
          work({
            lockStudentSnapshot: async () => null,
            findLockedObligations: vi.fn(),
            insertObligation: vi.fn(),
            updateObligation: vi.fn(),
          }),
        ),
      },
      { findByMssv: vi.fn().mockResolvedValue({ kind: 'unavailable' }), listAll: vi.fn() },
    );

    const result = await handler.execute(
      new SetStudentObligationCommand({ mssv: 'NEWSTU1', amountVnd: '800000' }),
    );
    expect(result).toEqual({ kind: 'student_service_unavailable' });
  });
});
