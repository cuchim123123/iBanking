import type {
  StudentSnapshotSyncPort,
  StudentSnapshotSyncSummary,
} from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { SyncStudentSnapshotsCommand } from './sync-student-snapshots.command';

export class SyncStudentSnapshotsHandler {
  constructor(private readonly snapshots: StudentSnapshotSyncPort) {}

  execute({ students }: SyncStudentSnapshotsCommand): Promise<StudentSnapshotSyncSummary> {
    return this.snapshots.syncStudentSnapshots(students);
  }
}
