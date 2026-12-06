import { StudentId } from '../../../domain/student-id';
import type { ObligationAdminView } from '../../ports/dao/obligation-admin-read.dao.port';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { MarkStudentObligationPaidCommand } from './mark-student-obligation-paid.command';

export type MarkStudentObligationPaidResult =
  | { kind: 'updated'; student: ObligationAdminView }
  | { kind: 'fixture_only' }
  | { kind: 'obligation_not_found' }
  | { kind: 'already_paid'; student: ObligationAdminView };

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

    return this.uow.inObligationTransaction<MarkStudentObligationPaidResult>(async (ctx) => {
      const snapshot = await ctx.lockStudentSnapshot(studentId);
      if (!snapshot) {
        return { kind: 'obligation_not_found' };
      }

      const obligations = await ctx.findLockedObligations(studentId);
      if (obligations.length === 0) {
        return { kind: 'obligation_not_found' };
      }

      const current = obligations[0]!;
      const obligation = current.obligation;

      const buildView = (): ObligationAdminView => ({
        mssv: obligation.studentId.value,
        fullName: snapshot.fullName,
        faculty: snapshot.faculty,
        enrollmentStatus: snapshot.enrollmentStatus,
        obligation: {
          obligationId: obligation.id,
          amountVnd: obligation.amountVnd,
          version: obligation.version,
          status: obligation.status,
        },
      });

      if (!obligation.isPayable()) {
        return { kind: 'already_paid', student: buildView() };
      }

      obligation.markPaid();
      await ctx.updateObligation(obligation, current.tuitionVersion + 1);
      return { kind: 'updated', student: buildView() };
    });
  }
}
