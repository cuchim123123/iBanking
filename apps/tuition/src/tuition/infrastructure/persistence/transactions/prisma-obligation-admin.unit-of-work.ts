import { Injectable } from '@nestjs/common';
import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { PrismaService } from '../../../../database/prisma.service';
import type { ObligationAdminView } from '../../../application/ports/dao/obligation-admin-read.dao.port';
import type {
  ObligationAdminUnitOfWork,
  StudentSnapshotSyncSummary,
} from '../../../application/ports/transactions/obligation-admin.unit-of-work.port';
import { StudentId, type TuitionFee, TuitionObligation } from '../../../domain';

type SnapshotRow = {
  mssv: string;
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
};

type LockedObligationRow = {
  id: string;
  mssv: string;
  amount_vnd: bigint;
  version: string;
  status: string;
  tuition_version: bigint;
};

@Injectable()
export class PrismaObligationAdminUnitOfWork implements ObligationAdminUnitOfWork {
  constructor(private readonly prisma: PrismaService) {}

  async syncStudentSnapshot(profile: StudentProfile): Promise<boolean> {
    const affected = await this.prisma.$executeRaw`
      INSERT INTO student_snapshots (
        mssv,
        full_name,
        faculty,
        enrollment_status,
        student_version,
        updated_at
      )
      VALUES (
        ${profile.mssv},
        ${profile.fullName},
        ${profile.faculty},
        ${profile.enrollmentStatus},
        ${BigInt(profile.studentVersion)},
        ${profile.updatedAt}::timestamptz
      )
      ON CONFLICT (mssv) DO UPDATE
      SET
        full_name = EXCLUDED.full_name,
        faculty = EXCLUDED.faculty,
        enrollment_status = EXCLUDED.enrollment_status,
        student_version = EXCLUDED.student_version,
        updated_at = EXCLUDED.updated_at
      WHERE EXCLUDED.student_version > student_snapshots.student_version
    `;
    return affected > 0;
  }

  async syncStudentSnapshots(profiles: StudentProfile[]): Promise<StudentSnapshotSyncSummary> {
    if (profiles.length === 0) {
      return { received: 0, applied: 0, staleSkipped: 0 };
    }

    // Coalesce duplicate MSSVs by highest studentVersion and sort in canonical ascending MSSV order
    // so concurrent snapshot syncs and reconciliations never deadlock (40P01).
    const latestByMssv = new Map<string, StudentProfile>();
    for (const profile of profiles) {
      const normalizedMssv = StudentId.from(profile.mssv).value;
      const normalizedProfile: StudentProfile = { ...profile, mssv: normalizedMssv };
      const existing = latestByMssv.get(normalizedMssv);
      if (!existing || normalizedProfile.studentVersion > existing.studentVersion) {
        latestByMssv.set(normalizedMssv, normalizedProfile);
      }
    }

    const sortedProfiles = [...latestByMssv.values()].sort((a, b) =>
      a.mssv < b.mssv ? -1 : a.mssv > b.mssv ? 1 : 0,
    );

    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const mssvs = sortedProfiles.map((p) => p.mssv);
        const fullNames = sortedProfiles.map((p) => p.fullName);
        const faculties = sortedProfiles.map((p) => p.faculty);
        const statuses = sortedProfiles.map((p) => p.enrollmentStatus);
        const versions = sortedProfiles.map((p) => BigInt(p.studentVersion));
        const updatedAts = sortedProfiles.map((p) => p.updatedAt);

        const applied = await tx.$executeRaw`
          INSERT INTO student_snapshots (
            mssv,
            full_name,
            faculty,
            enrollment_status,
            student_version,
            updated_at
          )
          SELECT
            u.mssv,
            u.full_name,
            u.faculty,
            u.enrollment_status,
            u.student_version,
            u.updated_at::timestamptz
          FROM unnest(
            ${mssvs}::text[],
            ${fullNames}::text[],
            ${faculties}::text[],
            ${statuses}::text[],
            ${versions}::bigint[],
            ${updatedAts}::text[]
          ) AS u(mssv, full_name, faculty, enrollment_status, student_version, updated_at)
          ORDER BY u.mssv ASC
          ON CONFLICT (mssv) DO UPDATE
          SET
            full_name = EXCLUDED.full_name,
            faculty = EXCLUDED.faculty,
            enrollment_status = EXCLUDED.enrollment_status,
            student_version = EXCLUDED.student_version,
            updated_at = EXCLUDED.updated_at
          WHERE EXCLUDED.student_version > student_snapshots.student_version
        `;

        return {
          received: profiles.length,
          applied,
          staleSkipped: profiles.length - applied,
        };
      }),
    );
  }

  async upsertOpenObligation(params: {
    studentId: StudentId;
    newObligationId: string;
    amount: TuitionFee;
  }): Promise<
    { kind: 'created' | 'updated'; student: ObligationAdminView } | { kind: 'student_not_found' }
  > {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const lockedSnapshots = await tx.$queryRaw<SnapshotRow[]>`
          SELECT
            mssv,
            full_name AS "fullName",
            faculty,
            enrollment_status AS "enrollmentStatus"
          FROM student_snapshots
          WHERE mssv = ${params.studentId.value}
          FOR NO KEY UPDATE
        `;
        if (lockedSnapshots.length === 0) {
          return { kind: 'student_not_found' };
        }

        const studentRow = lockedSnapshots[0]!;
        const lockedObligations = await tx.$queryRaw<LockedObligationRow[]>`
          SELECT id::text, mssv, amount_vnd, version, status, tuition_version
          FROM obligations
          WHERE mssv = ${studentRow.mssv}
          FOR NO KEY UPDATE
        `;

        if (lockedObligations.length === 0) {
          const obligation = TuitionObligation.create({
            id: params.newObligationId,
            studentId: studentRow.mssv,
            amount: params.amount,
            version: '1',
            status: 'OPEN',
          });

          await tx.$executeRaw`
          INSERT INTO obligations (
            id, mssv, amount_vnd, version, status, tuition_version, updated_at
          )
          VALUES (
            ${obligation.id}::uuid,
            ${studentRow.mssv},
            ${obligation.amount.amount},
            ${obligation.version},
            ${obligation.status},
            1,
            clock_timestamp()
          )
        `;

          return {
            kind: 'created',
            student: {
              mssv: StudentId.from(studentRow.mssv).value,
              fullName: studentRow.fullName,
              faculty: studentRow.faculty,
              enrollmentStatus: studentRow.enrollmentStatus,
              obligation: {
                obligationId: obligation.id,
                amountVnd: obligation.amountVnd,
                version: obligation.version,
                status: obligation.status,
              },
            },
          };
        }

        const currentRow = lockedObligations[0]!;
        const obligation = TuitionObligation.reconstitute({
          id: currentRow.id,
          studentId: currentRow.mssv,
          amount: currentRow.amount_vnd.toString(),
          version: currentRow.version,
          status: currentRow.status === 'PAID' ? 'PAID' : 'OPEN',
        });

        const changed = obligation.reviseFee(params.amount);
        if (changed) {
          await tx.$executeRaw`
          UPDATE obligations
          SET
            amount_vnd = ${obligation.amount.amount},
            version = ${obligation.version},
            tuition_version = tuition_version + 1,
            updated_at = clock_timestamp()
          WHERE id = ${obligation.id}::uuid
        `;
        }

        return {
          kind: 'updated',
          student: {
            mssv: StudentId.from(studentRow.mssv).value,
            fullName: studentRow.fullName,
            faculty: studentRow.faculty,
            enrollmentStatus: studentRow.enrollmentStatus,
            obligation: {
              obligationId: obligation.id,
              amountVnd: obligation.amountVnd,
              version: obligation.version,
              status: obligation.status,
            },
          },
        };
      }),
    );
  }
}
