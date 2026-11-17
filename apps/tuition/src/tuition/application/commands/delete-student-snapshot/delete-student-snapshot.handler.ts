import { StudentId } from '../../../domain/student-id';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { DeleteStudentSnapshotCommand } from './delete-student-snapshot.command';

export type DeleteStudentSnapshotResult = { kind: 'deleted' } | { kind: 'not_found' };

export class DeleteStudentSnapshotHandler {
  constructor(private readonly uow: ObligationAdminUnitOfWork) {}

  async execute(command: DeleteStudentSnapshotCommand): Promise<DeleteStudentSnapshotResult> {
    const studentId = StudentId.from(command.mssv);
    const deleted = await this.uow.deleteStudent(studentId);
    if (!deleted) {
      return { kind: 'not_found' };
    }
    return { kind: 'deleted' };
  }
}
