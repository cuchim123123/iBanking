import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import type { ClearStudentsCommand } from './clear-students.command';

export interface ClearStudentsResult {
  readonly deletedCount: number;
}

export class ClearStudentsHandler {
  constructor(private readonly uow: StudentUnitOfWork) {}

  async execute(_command?: ClearStudentsCommand): Promise<ClearStudentsResult> {
    void _command;
    const deletedCount = await this.uow.clearAllStudents();
    return { deletedCount };
  }
}
