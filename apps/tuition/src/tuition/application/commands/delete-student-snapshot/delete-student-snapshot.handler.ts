import { StudentId } from '../../../domain/student-id';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { DeleteStudentSnapshotCommand } from './delete-student-snapshot.command';

export type DeleteStudentSnapshotResult =
  { kind: 'deleted' } | { kind: 'not_found' } | { kind: 'fixture_only' };

export class DeleteStudentSnapshotHandler {
  constructor(
    private readonly uow: Pick<ObligationAdminUnitOfWork, 'deleteStudent'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute(command: DeleteStudentSnapshotCommand): Promise<DeleteStudentSnapshotResult> {
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    const studentId = StudentId.from(command.mssv);
    const deleted = await this.uow.deleteStudent(studentId);
    if (!deleted) {
      return { kind: 'not_found' };
    }
    return { kind: 'deleted' };
  }
}
