import { StudentId } from '../../../domain/student-id';
import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import type { DeleteStudentCommand } from './delete-student.command';

export type DeleteStudentResult =
  { kind: 'deleted' } | { kind: 'not_found' } | { kind: 'fixture_only' };

export class DeleteStudentHandler {
  constructor(
    private readonly uow: Pick<StudentUnitOfWork, 'deleteStudent'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute(command: DeleteStudentCommand): Promise<DeleteStudentResult> {
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    const studentId = StudentId.from(command.mssv);
    const deleted = await this.uow.deleteStudent(studentId);
    if (!deleted) {
      return { kind: 'not_found' };
    }
    return { kind: 'deleted' };
  }
}
