import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { ClearStudentSnapshotsCommand } from './clear-student-snapshots.command';

export interface ClearStudentSnapshotsResult {
  readonly deletedCount: number;
}

export class ClearStudentSnapshotsHandler {
  constructor(private readonly uow: ObligationAdminUnitOfWork) {}

  async execute(_command?: ClearStudentSnapshotsCommand): Promise<ClearStudentSnapshotsResult> {
    void _command;
    const deletedCount = await this.uow.clearAllStudents();
    return { deletedCount };
  }
}
