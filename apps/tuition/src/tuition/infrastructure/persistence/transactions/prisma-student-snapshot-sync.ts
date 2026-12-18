import { Injectable } from '@nestjs/common';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { PrismaService } from '../../../../database/prisma.service';
import type { StudentSnapshot } from '../../../application/student-snapshot';
import type {
  StudentSnapshotSyncPort,
  StudentSnapshotSyncSummary,
} from '../../../application/ports/transactions/obligation-admin.unit-of-work.port';
import { StudentId } from '../../../domain/student-id';

@Injectable()
export class PrismaStudentSnapshotSync implements StudentSnapshotSyncPort {
  constructor(private readonly prisma: PrismaService) {}

  async syncStudentSnapshots(
    profiles: readonly StudentSnapshot[],
  ): Promise<StudentSnapshotSyncSummary> {
    if (profiles.length === 0) {
      return { received: 0, applied: 0, staleSkipped: 0 };
    }

    // Coalesce duplicate MSSVs by highest studentVersion and sort in canonical ascending MSSV order
    // so concurrent snapshot syncs and reconciliations never deadlock (40P01).
    const latestByMssv = new Map<string, StudentSnapshot>();
    for (const profile of profiles) {
      const normalizedMssv = StudentId.from(profile.mssv).value;
      const normalizedProfile: StudentSnapshot = { ...profile, mssv: normalizedMssv };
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
}
