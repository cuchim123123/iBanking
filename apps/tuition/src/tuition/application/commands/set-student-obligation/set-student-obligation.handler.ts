import { StudentId } from '../../../domain/student-id';
import { TuitionFee } from '../../../domain/tuition-fee';
import { TuitionObligation } from '../../../domain/tuition-obligation';
import { obligationAdminView } from '../../obligation-admin-view';
import type { ObligationAdminView } from '../../ports/dao/obligation-admin-read.dao.port';
import type { StudentDirectoryPort } from '../../ports/external/student-directory.port';
import type {
  ObligationAdminUnitOfWork,
  StudentSnapshotSyncPort,
} from '../../ports/transactions/obligation-admin.unit-of-work.port';
import type { SetStudentObligationCommand } from './set-student-obligation.command';

export type SetStudentObligationResult =
  | { kind: 'created' | 'updated'; student: ObligationAdminView }
  | { kind: 'student_not_found' }
  | { kind: 'student_service_unavailable' }
  | { kind: 'obligation_conflict' };

export class SetStudentObligationHandler {
  constructor(
    private readonly uow: Pick<ObligationAdminUnitOfWork, 'inObligationTransaction'>,
    private readonly snapshots: StudentSnapshotSyncPort,
    private readonly directory: Pick<StudentDirectoryPort, 'findByMssv'>,
    private readonly allocateId: () => string,
  ) {}

  async execute({ data }: SetStudentObligationCommand): Promise<SetStudentObligationResult> {
    const studentId = StudentId.from(data.mssv);
    const amount = TuitionFee.from(data.amountVnd);
    const lookup = await this.directory.findByMssv(studentId);
    if (lookup.kind === 'not_found') return { kind: 'student_not_found' };
    if (lookup.kind === 'found') {
      await this.snapshots.syncStudentSnapshots([lookup.profile]);
    }

    return this.uow.inObligationTransaction<SetStudentObligationResult>(async (tx) => {
      const snapshot = await tx.lockStudentSnapshot(studentId);
      if (!snapshot) {
        return {
          kind: lookup.kind === 'unavailable' ? 'student_service_unavailable' : 'student_not_found',
        };
      }

      const current = await tx.lockObligation(studentId, data.expected?.obligationId);
      if (data.expected === null) {
        if (current) return { kind: 'obligation_conflict' };
        const obligation = TuitionObligation.create({
          id: this.allocateId(),
          studentId,
          amount,
          version: '1',
        });
        await tx.insertObligation(obligation);
        return { kind: 'created', student: obligationAdminView(snapshot, obligation) };
      }

      if (!current || !current.obligation.isPayableAtVersion(data.expected.version)) {
        return { kind: 'obligation_conflict' };
      }
      if (current.obligation.reviseFee(amount)) {
        await tx.updateObligation(current.obligation, current.tuitionVersion + 1n);
      }
      return { kind: 'updated', student: obligationAdminView(snapshot, current.obligation) };
    });
  }
}
