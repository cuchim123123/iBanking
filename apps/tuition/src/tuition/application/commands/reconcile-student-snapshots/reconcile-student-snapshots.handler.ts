import type { ReconcileStudentSnapshotsResponse } from '@ibanking/contracts/student';
import type { StudentDirectoryPort } from '../../ports/external/student-directory.port';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import { ReconcileStudentSnapshotsCommand } from './reconcile-student-snapshots.command';

export type ReconcileStudentSnapshotsResult =
  | ({ kind: 'reconciled' } & ReconcileStudentSnapshotsResponse)
  | { kind: 'student_service_unavailable' };

export class ReconcileStudentSnapshotsHandler {
  constructor(
    private readonly directory: StudentDirectoryPort,
    private readonly uow: ObligationAdminUnitOfWork,
  ) {}

  async execute(
    command: ReconcileStudentSnapshotsCommand = new ReconcileStudentSnapshotsCommand(),
  ): Promise<ReconcileStudentSnapshotsResult> {
    const listed = await this.directory.listAll(
      command.updatedAfter ? { updatedAfter: command.updatedAfter } : undefined,
    );
    if (listed.kind === 'unavailable') {
      return { kind: 'student_service_unavailable' };
    }

    const summary = await this.uow.syncStudentSnapshots(listed.profiles);
    return {
      kind: 'reconciled',
      fetched: summary.received,
      applied: summary.applied,
      staleSkipped: summary.staleSkipped,
    };
  }
}
