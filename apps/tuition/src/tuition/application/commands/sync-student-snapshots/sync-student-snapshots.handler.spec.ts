import { describe, expect, it, vi } from 'vitest';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import { SyncStudentSnapshotsCommand } from './sync-student-snapshots.command';
import { SyncStudentSnapshotsHandler } from './sync-student-snapshots.handler';

describe('SyncStudentSnapshotsHandler', () => {
  it('delegates version-fenced snapshot sync to the unit of work', async () => {
    const syncStudentSnapshots = vi.fn().mockResolvedValue({
      received: 2,
      applied: 1,
      staleSkipped: 1,
    });
    const handler = new SyncStudentSnapshotsHandler({
      syncStudentSnapshots,
    } as unknown as ObligationAdminUnitOfWork);

    const students = [
      {
        mssv: 'DEMO001',
        fullName: 'Updated Student',
        faculty: 'Software Engineering',
        enrollmentStatus: 'ACTIVE' as const,
        studentVersion: 3,
        updatedAt: '2026-11-16T03:00:00.000000Z',
      },
      {
        mssv: 'DEMO002',
        fullName: 'Stale Student',
        faculty: 'Information Systems',
        enrollmentStatus: 'ACTIVE' as const,
        studentVersion: 1,
        updatedAt: '2026-11-16T01:00:00.000000Z',
      },
    ];

    const summary = await handler.execute(new SyncStudentSnapshotsCommand(students));
    expect(syncStudentSnapshots).toHaveBeenCalledWith(students);
    expect(summary).toEqual({ received: 2, applied: 1, staleSkipped: 1 });
  });
});
