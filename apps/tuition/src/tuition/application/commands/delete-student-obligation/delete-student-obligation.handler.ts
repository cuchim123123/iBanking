import { StudentId } from '../../../domain/student-id';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { DeleteStudentObligationCommand } from './delete-student-obligation.command';

export type DeleteStudentObligationResult = { kind: 'deleted' } | { kind: 'not_found' };

export class DeleteStudentObligationHandler {
  constructor(private readonly uow: ObligationAdminUnitOfWork) {}

  async execute(command: DeleteStudentObligationCommand): Promise<DeleteStudentObligationResult> {
    const studentId = StudentId.from(command.mssv);
    const deleted = await this.uow.deleteObligation(studentId);
    if (!deleted) {
      return { kind: 'not_found' };
    }
    return { kind: 'deleted' };
  }
}
