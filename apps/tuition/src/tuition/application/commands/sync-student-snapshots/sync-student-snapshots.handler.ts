import type {
  ObligationAdminUnitOfWork,
  StudentSnapshotSyncSummary,
} from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { SyncStudentSnapshotsCommand } from './sync-student-snapshots.command';

export class SyncStudentSnapshotsHandler {
  constructor(private readonly uow: ObligationAdminUnitOfWork) {}

  execute({ students }: SyncStudentSnapshotsCommand): Promise<StudentSnapshotSyncSummary> {
    return this.uow.syncStudentSnapshots(students);
  }
}
