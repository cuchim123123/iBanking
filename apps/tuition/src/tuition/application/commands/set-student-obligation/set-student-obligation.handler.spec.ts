import { describe, expect, it, vi } from 'vitest';
import { DomainInvariantViolation } from '../../../domain/domain-error';
import { SetStudentObligationCommand } from './set-student-obligation.command';
import { SetStudentObligationHandler } from './set-student-obligation.handler';

describe('SetStudentObligationHandler', () => {
  it('validates student profile via directory, syncs snapshot, and upserts open tuition obligation', async () => {
    const syncStudentSnapshot = vi.fn().mockResolvedValue(undefined);
    const upsertOpenObligation = vi.fn().mockResolvedValue({
      kind: 'updated',
      student: {
        mssv: 'DEMO001',
        fullName: 'Demo Student',
        obligation: {
          obligationId: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
          amountVnd: '950000',
          version: '2',
          status: 'OPEN',
        },
      },
    });
    const handler = new SetStudentObligationHandler(
      {
        syncStudentSnapshot,
        syncStudentSnapshots: vi.fn(),
        upsertOpenObligation,
        deleteStudent: vi.fn(),
        clearAllStudents: vi.fn(),
        deleteObligation: vi.fn(),
        markObligationPaid: vi.fn(),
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
    expect(syncStudentSnapshot).toHaveBeenCalledTimes(1);
    expect(upsertOpenObligation).toHaveBeenCalledTimes(1);
  });

  it('rejects non-positive tuition values before calling student directory or persistence', async () => {
    const findByMssv = vi.fn();
    const upsertOpenObligation = vi.fn();
    const handler = new SetStudentObligationHandler(
      {
        syncStudentSnapshot: vi.fn(),
        syncStudentSnapshots: vi.fn(),
        upsertOpenObligation,
        deleteStudent: vi.fn(),
        clearAllStudents: vi.fn(),
        deleteObligation: vi.fn(),
        markObligationPaid: vi.fn(),
      },
      { findByMssv, listAll: vi.fn() },
    );

    await expect(
      handler.execute(new SetStudentObligationCommand({ mssv: 'DEMO001', amountVnd: '0' })),
    ).rejects.toBeInstanceOf(DomainInvariantViolation);
    expect(findByMssv).not.toHaveBeenCalled();
    expect(upsertOpenObligation).not.toHaveBeenCalled();
  });

  it('returns student_service_unavailable when Student service is down and no local snapshot exists', async () => {
    const handler = new SetStudentObligationHandler(
      {
        syncStudentSnapshot: vi.fn(),
        syncStudentSnapshots: vi.fn(),
        upsertOpenObligation: vi.fn().mockResolvedValue({ kind: 'student_not_found' }),
        deleteStudent: vi.fn(),
        clearAllStudents: vi.fn(),
        deleteObligation: vi.fn(),
        markObligationPaid: vi.fn(),
      },
      { findByMssv: vi.fn().mockResolvedValue({ kind: 'unavailable' }), listAll: vi.fn() },
    );

    const result = await handler.execute(
      new SetStudentObligationCommand({ mssv: 'NEWSTU1', amountVnd: '800000' }),
    );
    expect(result).toEqual({ kind: 'student_service_unavailable' });
  });
});
