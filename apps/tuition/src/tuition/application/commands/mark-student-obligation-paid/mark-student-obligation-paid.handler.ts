import { StudentId } from '../../../domain/student-id';
import { obligationAdminView } from '../../obligation-admin-view';
import type { ObligationAdminView } from '../../ports/dao/obligation-admin-read.dao.port';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { MarkStudentObligationPaidCommand } from './mark-student-obligation-paid.command';

export type MarkStudentObligationPaidResult =
  | { kind: 'updated' | 'already_paid'; student: ObligationAdminView }
  | { kind: 'fixture_only' }
  | { kind: 'obligation_conflict' };

export class MarkStudentObligationPaidHandler {
  constructor(
    private readonly uow: Pick<ObligationAdminUnitOfWork, 'inObligationTransaction'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute({
    data,
  }: MarkStudentObligationPaidCommand): Promise<MarkStudentObligationPaidResult> {
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    const studentId = StudentId.from(data.mssv);
    return this.uow.inObligationTransaction<MarkStudentObligationPaidResult>(async (tx) => {
      const snapshot = await tx.lockStudentSnapshot(studentId);
      if (!snapshot) return { kind: 'obligation_conflict' };
      const current = await tx.lockObligation(studentId, data.expected.obligationId);
      if (!current || current.obligation.version !== data.expected.version) {
        return { kind: 'obligation_conflict' };
      }
      const { obligation } = current;
      if (!obligation.isPayable())
        return { kind: 'already_paid', student: obligationAdminView(snapshot, obligation) };
      obligation.markPaid();
      await tx.updateObligation(obligation, current.tuitionVersion + 1n);
      return { kind: 'updated', student: obligationAdminView(snapshot, obligation) };
    });
  }
}
