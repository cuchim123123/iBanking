import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import type { ClearStudentsCommand } from './clear-students.command';

export type ClearStudentsResult =
  { kind: 'deleted'; deletedCount: number } | { kind: 'fixture_only' };

export class ClearStudentsHandler {
  constructor(
    private readonly uow: Pick<StudentUnitOfWork, 'clearAllStudents'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute(_command: ClearStudentsCommand): Promise<ClearStudentsResult> {
    void _command;
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    const deletedCount = await this.uow.clearAllStudents();
    return { kind: 'deleted', deletedCount };
  }
}
