import { StudentId } from '../../../domain/student-id';
import type { ObligationAdminView } from '../../ports/dao/obligation-admin-read.dao.port';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { MarkStudentObligationPaidCommand } from './mark-student-obligation-paid.command';

export type MarkStudentObligationPaidResult =
  | { kind: 'updated'; student: ObligationAdminView }
  | { kind: 'obligation_not_found' }
  | { kind: 'already_paid'; student: ObligationAdminView };

export class MarkStudentObligationPaidHandler {
  constructor(private readonly uow: ObligationAdminUnitOfWork) {}

  async execute({
    data,
  }: MarkStudentObligationPaidCommand): Promise<MarkStudentObligationPaidResult> {
    const studentId = StudentId.from(data.mssv);
    return this.uow.markObligationPaid({ studentId });
  }
}
