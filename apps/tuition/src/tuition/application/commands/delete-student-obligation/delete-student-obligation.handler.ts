import { StudentId } from '../../../domain/student-id';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { DeleteStudentObligationCommand } from './delete-student-obligation.command';

export type DeleteStudentObligationResult = {
  kind: 'deleted' | 'obligation_conflict' | 'fixture_only';
};

export class DeleteStudentObligationHandler {
  constructor(
    private readonly uow: Pick<ObligationAdminUnitOfWork, 'inObligationTransaction'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute({
    mssv,
    expected,
  }: DeleteStudentObligationCommand): Promise<DeleteStudentObligationResult> {
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    const studentId = StudentId.from(mssv);
    return this.uow.inObligationTransaction<DeleteStudentObligationResult>(async (tx) => {
      await tx.lockStudentSnapshot(studentId);
      const current = await tx.lockObligation(studentId, expected.obligationId);
      if (!current || !current.obligation.isPayableAtVersion(expected.version)) {
        return { kind: 'obligation_conflict' };
      }
      await tx.deleteObligation(current.obligation);
      return { kind: 'deleted' };
    });
  }
}
