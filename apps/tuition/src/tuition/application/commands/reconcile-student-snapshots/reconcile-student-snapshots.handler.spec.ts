import { describe, expect, it, vi } from 'vitest';
import type { StudentDirectoryPort } from '../../ports/external/student-directory.port';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import { ReconcileStudentSnapshotsCommand } from './reconcile-student-snapshots.command';
import { ReconcileStudentSnapshotsHandler } from './reconcile-student-snapshots.handler';

describe('ReconcileStudentSnapshotsHandler', () => {
  it('pulls student profiles from Student Management and applies version-fenced snapshots', async () => {
    const profiles = [
      {
        mssv: 'DEMO001',
        fullName: 'Demo Student Updated',
        faculty: 'Computer Science',
        enrollmentStatus: 'ACTIVE' as const,
        studentVersion: 2,
        updatedAt: '2026-11-16T03:00:00.000000Z',
      },
    ];
    const listAll = vi.fn().mockResolvedValue({ kind: 'ok', profiles });
    const syncStudentSnapshots = vi
      .fn()
      .mockResolvedValue({ received: 1, applied: 1, staleSkipped: 0 });
    const handler = new ReconcileStudentSnapshotsHandler(
      { listAll } as unknown as StudentDirectoryPort,
      { syncStudentSnapshots } as unknown as ObligationAdminUnitOfWork,
    );

    const result = await handler.execute(
      new ReconcileStudentSnapshotsCommand('2026-11-16T02:00:00.000Z'),
    );

    expect(listAll).toHaveBeenCalledWith({ updatedAfter: '2026-11-16T02:00:00.000Z' });
    expect(syncStudentSnapshots).toHaveBeenCalledWith(profiles);
    expect(result).toEqual({ kind: 'reconciled', fetched: 1, applied: 1, staleSkipped: 0 });
  });

  it('returns student_service_unavailable when Student Management cannot be reached', async () => {
    const syncStudentSnapshots = vi.fn();
    const handler = new ReconcileStudentSnapshotsHandler(
      {
        listAll: vi.fn().mockResolvedValue({ kind: 'unavailable' }),
      } as unknown as StudentDirectoryPort,
      { syncStudentSnapshots } as unknown as ObligationAdminUnitOfWork,
    );

    const result = await handler.execute(new ReconcileStudentSnapshotsCommand());
    expect(result).toEqual({ kind: 'student_service_unavailable' });
    expect(syncStudentSnapshots).not.toHaveBeenCalled();
  });
});
