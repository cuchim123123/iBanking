import { randomUUID } from 'node:crypto';
import { StudentId } from '../../../domain/student-id';
import { TuitionFee } from '../../../domain/tuition-fee';
import type { ObligationAdminView } from '../../ports/dao/obligation-admin-read.dao.port';
import type { StudentDirectoryPort } from '../../ports/external/student-directory.port';
import type { ObligationAdminUnitOfWork } from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { SetStudentObligationCommand } from './set-student-obligation.command';

export type SetStudentObligationResult =
  | { kind: 'created' | 'updated'; student: ObligationAdminView }
  | { kind: 'student_not_found' }
  | { kind: 'student_service_unavailable' };

export class SetStudentObligationHandler {
  constructor(
    private readonly uow: ObligationAdminUnitOfWork,
    private readonly directory: StudentDirectoryPort,
  ) {}

  async execute({ data }: SetStudentObligationCommand): Promise<SetStudentObligationResult> {
    const studentId = StudentId.from(data.mssv);
    const amount = TuitionFee.from(data.amountVnd);

    const lookup = await this.directory.findByMssv(studentId);
    if (lookup.kind === 'not_found') {
      return { kind: 'student_not_found' };
    }
    if (lookup.kind === 'found') {
      await this.uow.syncStudentSnapshot(lookup.profile);
    }

    const result = await this.uow.upsertOpenObligation({
      studentId,
      newObligationId: randomUUID(),
      amount,
    });
    if (result.kind === 'student_not_found' && lookup.kind === 'unavailable') {
      return { kind: 'student_service_unavailable' };
    }
    return result;
  }
}
