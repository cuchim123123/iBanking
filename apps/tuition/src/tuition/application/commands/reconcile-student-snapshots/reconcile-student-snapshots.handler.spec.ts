import { describe, expect, it, vi } from 'vitest';
import type { StudentSnapshot } from '../../student-snapshot';
import { ReconcileStudentSnapshotsCommand } from './reconcile-student-snapshots.command';
import { ReconcileStudentSnapshotsHandler } from './reconcile-student-snapshots.handler';

const updatedAfter = '2026-11-16T02:00:00.000Z';
const profile: StudentSnapshot = {
  mssv: 'DEMO001',
  fullName: 'Demo Student',
  faculty: 'Engineering',
  enrollmentStatus: 'ACTIVE',
  studentVersion: 2,
  updatedAt: updatedAfter,
};

describe('ReconcileStudentSnapshotsHandler', () => {
  it('preserves the source cutoff across pages and reports the entire sweep', async () => {
    const finalProfile = { ...profile, mssv: 'DEMO002' };
    const listPage = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'ok', profiles: [profile], nextCursor: profile.mssv })
      .mockResolvedValueOnce({ kind: 'ok', profiles: [finalProfile], nextCursor: null });
    const syncStudentSnapshots = vi
      .fn()
      .mockResolvedValueOnce({ received: 1, applied: 1, staleSkipped: 0 })
      .mockResolvedValueOnce({ received: 1, applied: 0, staleSkipped: 1 });
    const handler = new ReconcileStudentSnapshotsHandler({ listPage }, { syncStudentSnapshots });

    await expect(
      handler.execute(new ReconcileStudentSnapshotsCommand(updatedAfter)),
    ).resolves.toEqual({
      kind: 'reconciled',
      fetched: 2,
      applied: 1,
      staleSkipped: 1,
    });
    expect(listPage).toHaveBeenNthCalledWith(1, { updatedAfter, afterMssv: undefined });
    expect(listPage).toHaveBeenNthCalledWith(2, { updatedAfter, afterMssv: profile.mssv });
    expect(syncStudentSnapshots).toHaveBeenNthCalledWith(2, [finalProfile]);
  });

  it.each([{ kind: 'unavailable' }, { kind: 'ok', profiles: [profile], nextCursor: profile.mssv }])(
    'fails an incomplete sweep on an unavailable page or invalid cursor',
    async (secondPage) => {
      const listPage = vi
        .fn()
        .mockResolvedValueOnce({ kind: 'ok', profiles: [profile], nextCursor: profile.mssv })
        .mockResolvedValueOnce(secondPage);
      const syncStudentSnapshots = vi
        .fn()
        .mockResolvedValue({ received: 1, applied: 1, staleSkipped: 0 });
      const handler = new ReconcileStudentSnapshotsHandler({ listPage }, { syncStudentSnapshots });

      await expect(handler.execute()).resolves.toEqual({ kind: 'student_service_unavailable' });
      expect(syncStudentSnapshots).toHaveBeenCalledTimes(1);
    },
  );
});
