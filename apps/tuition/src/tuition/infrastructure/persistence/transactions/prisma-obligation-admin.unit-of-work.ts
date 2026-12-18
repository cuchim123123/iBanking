import { Injectable } from '@nestjs/common';
import type { StudentSnapshotDetails } from '../../../application/student-snapshot';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  LockedObligationRecord,
  ObligationAdminTxContext,
  ObligationAdminUnitOfWork,
} from '../../../application/ports/transactions/obligation-admin.unit-of-work.port';
import { StudentId, TuitionObligation, type ObligationStatus } from '../../../domain';

type LockedObligationRow = {
  id: string;
  mssv: string;
  amount_vnd: bigint;
  version: string;
  status: ObligationStatus;
  tuition_version: bigint;
};

@Injectable()
export class PrismaObligationAdminUnitOfWork implements ObligationAdminUnitOfWork {
  constructor(private readonly prisma: PrismaService) {}

  inObligationTransaction<T>(work: (ctx: ObligationAdminTxContext) => Promise<T>): Promise<T> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const ctx: ObligationAdminTxContext = {
          lockStudentSnapshot: async (
            studentId: StudentId,
          ): Promise<StudentSnapshotDetails | null> => {
            const lockedSnapshots = await tx.$queryRaw<StudentSnapshotDetails[]>`
              SELECT
                mssv,
                full_name AS "fullName",
                faculty,
                enrollment_status AS "enrollmentStatus"
              FROM student_snapshots
              WHERE mssv = ${studentId.value}
              FOR NO KEY UPDATE
            `;
            return lockedSnapshots[0] ?? null;
          },
          lockObligation: async (
            studentId: StudentId,
            obligationId?: string,
          ): Promise<LockedObligationRecord | null> => {
            const lockedObligations = await tx.$queryRaw<LockedObligationRow[]>`
              SELECT id::text, mssv, amount_vnd, version, status, tuition_version
              FROM obligations
              WHERE mssv = ${studentId.value}
              AND ((${obligationId ?? null}::uuid IS NULL AND status = 'OPEN') OR id = ${obligationId ?? null}::uuid)
              FOR NO KEY UPDATE
            `;
            const row = lockedObligations[0];
            return row
              ? {
                  obligation: TuitionObligation.reconstitute({
                    id: row.id,
                    studentId: row.mssv,
                    amount: row.amount_vnd.toString(),
                    version: row.version,
                    status: row.status,
                  }),
                  tuitionVersion: row.tuition_version,
                }
              : null;
          },
          insertObligation: async (obligation: TuitionObligation): Promise<void> => {
            await tx.$executeRaw`
              INSERT INTO obligations (
                id, mssv, amount_vnd, version, status, tuition_version, updated_at
              )
              VALUES (
                ${obligation.id}::uuid,
                ${obligation.studentId.value},
                ${obligation.amount.amount},
                ${obligation.version},
                ${obligation.status},
                1,
                clock_timestamp()
              )
            `;
          },
          updateObligation: async (
            obligation: TuitionObligation,
            nextTuitionVersion: bigint,
          ): Promise<void> => {
            await tx.$executeRaw`
              UPDATE obligations
              SET
                amount_vnd = ${obligation.amount.amount},
                version = ${obligation.version},
                status = ${obligation.status},
                tuition_version = ${nextTuitionVersion},
                updated_at = clock_timestamp()
              WHERE id = ${obligation.id}::uuid
            `;
          },
          deleteObligation: async (obligation) => {
            await tx.$executeRaw`DELETE FROM obligations WHERE id = ${obligation.id}::uuid`;
          },
        };
        return work(ctx);
      }),
    );
  }

  async deleteStudent(studentId: StudentId): Promise<boolean> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT mssv FROM student_snapshots WHERE mssv = ${studentId.value} FOR UPDATE
        `;
        const obligations = await tx.$executeRaw`
          DELETE FROM obligations WHERE mssv = ${studentId.value}
        `;
        const snapshots = await tx.$executeRaw`
          DELETE FROM student_snapshots WHERE mssv = ${studentId.value}
        `;
        return snapshots > 0 || obligations > 0;
      }),
    );
  }

  async clearAllStudents(): Promise<number> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT mssv FROM student_snapshots ORDER BY mssv FOR UPDATE`;
        await tx.$executeRaw`DELETE FROM obligations`;
        return tx.$executeRaw`DELETE FROM student_snapshots`;
      }),
    );
  }
}
