import { uuidv7 } from '@ibanking/contracts';
import { StudentId } from '../../../domain/student-id';
import { TuitionFee } from '../../../domain/tuition-fee';
import { TuitionObligation } from '../../../domain/tuition-obligation';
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

    const result = await this.uow.inObligationTransaction<
      { kind: 'created' | 'updated'; student: ObligationAdminView } | { kind: 'student_not_found' }
    >(async (ctx) => {
      const snapshot = await ctx.lockStudentSnapshot(studentId);
      if (!snapshot) {
        return { kind: 'student_not_found' };
      }

      const obligations = await ctx.findLockedObligations(studentId);
      const openRecord = obligations.find((entry) => entry.obligation.isPayable());

      if (!openRecord) {
        const obligation = TuitionObligation.create({
          id: uuidv7(),
          studentId: snapshot.mssv,
          amount,
          version: '1',
          status: 'OPEN',
        });
        await ctx.insertObligation(obligation);
        return {
          kind: 'created',
          student: {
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
          },
        };
      }

      const obligation = openRecord.obligation;
      const changed = obligation.reviseFee(amount);
      if (changed) {
        await ctx.updateObligation(obligation, openRecord.tuitionVersion + 1);
      }

      return {
        kind: 'updated',
        student: {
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
        },
      };
    });

    if (result.kind === 'student_not_found' && lookup.kind === 'unavailable') {
      return { kind: 'student_service_unavailable' };
    }
    return result;
  }
}
