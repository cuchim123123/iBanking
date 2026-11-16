import { Injectable } from '@nestjs/common';
import type { EnrollmentStatus } from '@ibanking/contracts/student';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  ObligationAdminReadPort,
  ObligationAdminView,
} from '../../../application/ports/dao/obligation-admin-read.dao.port';
import { StudentId, TuitionObligation } from '../../../domain';

type SnapshotWithObligationRow = {
  mssv: string;
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
  obligationId: string | null;
  amountVnd: bigint | null;
  version: string | null;
  status: string | null;
};

@Injectable()
export class PrismaObligationAdminDao implements ObligationAdminReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async listStudentObligations(): Promise<ObligationAdminView[]> {
    const rows = await this.prisma.$queryRaw<SnapshotWithObligationRow[]>`
      SELECT
        COALESCE(s.mssv, o.mssv) AS mssv,
        COALESCE(s.full_name, o.mssv) AS "fullName",
        COALESCE(s.faculty, 'General Studies') AS faculty,
        COALESCE(s.enrollment_status, 'ACTIVE') AS "enrollmentStatus",
        o.id::text AS "obligationId",
        o.amount_vnd AS "amountVnd",
        o.version AS version,
        o.status AS status
      FROM student_snapshots s
      FULL OUTER JOIN obligations o ON upper(o.mssv) = upper(s.mssv)
      ORDER BY COALESCE(s.mssv, o.mssv) ASC
    `;

    return rows.map((row) => {
      const normalizedStudentId = StudentId.from(row.mssv);
      const obligation =
        row.obligationId && row.amountVnd !== null && row.version && row.status
          ? TuitionObligation.reconstitute({
              id: row.obligationId,
              studentId: normalizedStudentId,
              amount: row.amountVnd.toString(),
              version: row.version,
              status: row.status === 'PAID' ? 'PAID' : 'OPEN',
            })
          : null;

      return {
        mssv: normalizedStudentId.value,
        fullName: row.fullName,
        faculty: row.faculty,
        enrollmentStatus: row.enrollmentStatus,
        obligation: obligation
          ? {
              obligationId: obligation.id,
              amountVnd: obligation.amountVnd,
              version: obligation.version,
              status: obligation.status,
            }
          : null,
      };
    });
  }
}
