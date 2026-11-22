import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client-tuition';
import type { EnrollmentStatus } from '@ibanking/contracts/student';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  ObligationAdminReadPort,
  ObligationAdminView,
  TuitionDurabilityRow,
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
      SELECT DISTINCT ON (COALESCE(s.mssv, o.mssv))
        COALESCE(s.mssv, o.mssv) AS mssv,
        COALESCE(s.full_name, o.mssv) AS "fullName",
        COALESCE(s.faculty, 'General Studies') AS faculty,
        COALESCE(s.enrollment_status, 'ACTIVE') AS "enrollmentStatus",
        o.id::text AS "obligationId",
        o.amount_vnd AS "amountVnd",
        o.version AS version,
        o.status AS status
      FROM student_snapshots s
      FULL OUTER JOIN obligations o ON o.mssv = s.mssv
      ORDER BY COALESCE(s.mssv, o.mssv) ASC, CASE WHEN o.status = 'OPEN' THEN 0 ELSE 1 END, o.updated_at DESC NULLS LAST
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

  async inspectDurability(paymentId?: string): Promise<TuitionDurabilityRow[]> {
    const whereClause = paymentId
      ? Prisma.sql`WHERE c.payment_id = ${paymentId}::uuid OR s.payment_id = ${paymentId}::uuid`
      : Prisma.empty;

    return this.prisma.$queryRaw<TuitionDurabilityRow[]>`
      SELECT
        c.payment_id::text AS payment_id,
        o.id::text AS obligation_id,
        o.mssv AS mssv,
        o.status AS obligation_status,
        o.amount_vnd::text AS amount_vnd,
        o.version AS version,
        c.outcome AS confirmation_outcome,
        to_char(c.accept_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS accept_until,
        s.id::text AS settlement_id,
        c.export_position::text AS export_position,
        wd.status AS decide_status,
        wd.attempts AS decide_attempts,
        wc.status AS callback_status,
        wc.attempts AS callback_attempts,
        to_char(s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS accepted_at
      FROM obligations o
      LEFT JOIN confirmation_operations c
        ON (c.request_envelope->>'obligationId')::uuid = o.id
      LEFT JOIN settlements s
        ON s.obligation_id = o.id
       AND (c.payment_id IS NULL OR s.payment_id = c.payment_id)
      LEFT JOIN work wd
        ON wd.bank_id = c.bank_id
       AND wd.payment_id = c.payment_id
       AND wd.operation = 'DECIDE'
      LEFT JOIN work wc
        ON wc.bank_id = c.bank_id
       AND wc.payment_id = c.payment_id
       AND wc.operation = 'CALLBACK'
      ${whereClause}
      ORDER BY c.export_position DESC NULLS LAST, o.updated_at DESC, o.mssv ASC
      LIMIT 30
    `;
  }
}
