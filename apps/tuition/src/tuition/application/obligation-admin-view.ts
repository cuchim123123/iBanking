import type { TuitionObligation } from '../domain/tuition-obligation';
import type { ObligationAdminView } from './ports/dao/obligation-admin-read.dao.port';
import type { StudentSnapshotDetails } from './student-snapshot';

export function obligationAdminView(
  student: StudentSnapshotDetails,
  obligation: TuitionObligation,
): ObligationAdminView {
  return {
    ...student,
    obligation: {
      obligationId: obligation.id,
      amountVnd: obligation.amountVnd,
      version: obligation.version,
      status: obligation.status,
    },
  };
}
