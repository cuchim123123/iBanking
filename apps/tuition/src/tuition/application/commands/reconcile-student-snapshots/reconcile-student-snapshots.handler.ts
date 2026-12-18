import type { StudentDirectoryPort } from '../../ports/external/student-directory.port';
import type { StudentSnapshotSyncPort } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import { ReconcileStudentSnapshotsCommand } from './reconcile-student-snapshots.command';

export type ReconcileStudentSnapshotsResult =
  | { kind: 'reconciled'; fetched: number; applied: number; staleSkipped: number }
  | { kind: 'student_service_unavailable' };

export class ReconcileStudentSnapshotsHandler {
  constructor(
    private readonly directory: Pick<StudentDirectoryPort, 'listPage'>,
    private readonly snapshots: StudentSnapshotSyncPort,
  ) {}

  async execute(
    command: ReconcileStudentSnapshotsCommand = new ReconcileStudentSnapshotsCommand(),
  ): Promise<ReconcileStudentSnapshotsResult> {
    const totals = { fetched: 0, applied: 0, staleSkipped: 0 };
    const seen = new Set<string>();
    let afterMssv: string | undefined;
    do {
      const page = await this.directory.listPage({ updatedAfter: command.updatedAfter, afterMssv });
      if (page.kind === 'unavailable' || (page.nextCursor !== null && seen.has(page.nextCursor))) {
        return { kind: 'student_service_unavailable' };
      }
      const summary = await this.snapshots.syncStudentSnapshots(page.profiles);
      totals.fetched += summary.received;
      totals.applied += summary.applied;
      totals.staleSkipped += summary.staleSkipped;
      afterMssv = page.nextCursor ?? undefined;
      if (afterMssv !== undefined) seen.add(afterMssv);
    } while (afterMssv !== undefined);
    return { kind: 'reconciled', ...totals };
  }
}
