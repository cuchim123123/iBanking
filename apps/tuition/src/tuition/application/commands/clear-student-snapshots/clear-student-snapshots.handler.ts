import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { ClearStudentSnapshotsCommand } from './clear-student-snapshots.command';

export type ClearStudentSnapshotsResult =
  { kind: 'deleted'; deletedCount: number } | { kind: 'fixture_only' };

export class ClearStudentSnapshotsHandler {
  constructor(
    private readonly uow: Pick<ObligationAdminUnitOfWork, 'clearAllStudents'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute(_command: ClearStudentSnapshotsCommand): Promise<ClearStudentSnapshotsResult> {
    void _command;
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    const deletedCount = await this.uow.clearAllStudents();
    return { kind: 'deleted', deletedCount };
  }
}
