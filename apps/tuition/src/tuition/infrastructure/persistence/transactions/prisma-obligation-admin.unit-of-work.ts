import { Injectable } from '@nestjs/common';
import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  LockedObligationRecord,
  LockedStudentSnapshotRecord,
  ObligationAdminTxContext,
  ObligationAdminUnitOfWork,
  StudentSnapshotSyncSummary,
} from '../../../application/ports/transactions/obligation-admin.unit-of-work.port';
import { DomainInvariantViolation, StudentId, TuitionObligation } from '../../../domain';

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

  inObligationTransaction<T>(work: (ctx: ObligationAdminTxContext) => Promise<T>): Promise<T> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const ctx: ObligationAdminTxContext = {
          lockStudentSnapshot: async (
            studentId: StudentId,
          ): Promise<LockedStudentSnapshotRecord | null> => {
            const lockedSnapshots = await tx.$queryRaw<SnapshotRow[]>`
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
          findLockedObligations: async (
            studentId: StudentId,
          ): Promise<LockedObligationRecord[]> => {
            const lockedObligations = await tx.$queryRaw<LockedObligationRow[]>`
              SELECT id::text, mssv, amount_vnd, version, status, tuition_version
              FROM obligations
              WHERE mssv = ${studentId.value}
              ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, updated_at DESC
              FOR NO KEY UPDATE
            `;
            return lockedObligations.map((row) => ({
              obligation: TuitionObligation.reconstitute({
                id: row.id,
                studentId: row.mssv,
                amount: row.amount_vnd.toString(),
                version: row.version,
                status: row.status === 'PAID' ? 'PAID' : 'OPEN',
              }),
              tuitionVersion: Number(row.tuition_version),
            }));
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
            nextTuitionVersion: number,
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
        };
        return work(ctx);
      }),
    );
  }

  async deleteStudent(studentId: StudentId): Promise<boolean> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        // Canonical lock order matching inDecisionTransaction:
        // 1. Lock queued confirmation_operations -> 2. Lock student_snapshots & obligations FOR UPDATE
        await tx.$queryRaw`
          SELECT c.bank_id, c.payment_id
          FROM confirmation_operations c
          JOIN obligations o ON (c.request_envelope->>'obligationId')::uuid = o.id
          WHERE o.mssv = ${studentId.value}
            AND c.export_position IS NULL
          FOR UPDATE OF c
        `;
        await tx.$queryRaw`
          SELECT mssv FROM student_snapshots WHERE mssv = ${studentId.value} FOR UPDATE
        `;
        const openObligations = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM obligations WHERE mssv = ${studentId.value} AND status = 'OPEN' FOR UPDATE
        `;

        // Settlements are immutable legal records (INV-002 protection).
        const settlements = await tx.$queryRaw<{ count: bigint }[]>`
          SELECT COUNT(*)::bigint AS count
          FROM settlements s
          JOIN obligations o ON o.id = s.obligation_id
          WHERE o.mssv = ${studentId.value}
        `;
        if (settlements[0] && Number(settlements[0].count) > 0) {
          throw new DomainInvariantViolation(
            `Cannot delete student ${studentId.value} with settled tuition records (INV-002 immutability protection).`,
          );
        }

        if (openObligations.length > 0) {
          const openIds = openObligations.map((obl) => obl.id);
          await tx.$executeRaw`
            DELETE FROM work_redrives WHERE work_id IN (
              SELECT w.id FROM work w
              JOIN confirmation_operations c ON c.bank_id = w.bank_id AND c.payment_id = w.payment_id
              WHERE (c.request_envelope->>'obligationId')::uuid = ANY(${openIds}::uuid[])
                AND c.export_position IS NULL
            )
          `;
          await tx.$executeRaw`
            DELETE FROM work WHERE (bank_id, payment_id) IN (
              SELECT c.bank_id, c.payment_id FROM confirmation_operations c
              WHERE (c.request_envelope->>'obligationId')::uuid = ANY(${openIds}::uuid[])
                AND c.export_position IS NULL
            )
          `;
          await tx.$executeRaw`
            DELETE FROM confirmation_operations
            WHERE (request_envelope->>'obligationId')::uuid = ANY(${openIds}::uuid[])
              AND export_position IS NULL
          `;
        }

        const obligationsDeleted = await tx.$executeRaw`
          DELETE FROM obligations WHERE mssv = ${studentId.value} AND status = 'OPEN'
        `;
        const snapshotDeleted = await tx.$executeRaw`
          DELETE FROM student_snapshots WHERE mssv = ${studentId.value}
        `;

        return snapshotDeleted > 0 || obligationsDeleted > 0;
      }),
    );
  }

  async clearAllStudents(): Promise<number> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        // Lock unpublished confirmation_operations first to prevent concurrent commit turning them terminal mid-delete
        await tx.$queryRaw`
          SELECT bank_id, payment_id FROM confirmation_operations WHERE export_position IS NULL FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT id FROM obligations WHERE id NOT IN (SELECT obligation_id FROM settlements) FOR UPDATE
        `;
        await tx.$executeRaw`
          DELETE FROM work_redrives WHERE work_id IN (
            SELECT w.id FROM work w
            JOIN confirmation_operations c ON c.bank_id = w.bank_id AND c.payment_id = w.payment_id
            WHERE c.export_position IS NULL
          )
        `;
        await tx.$executeRaw`
          DELETE FROM work WHERE (bank_id, payment_id) IN (
            SELECT c.bank_id, c.payment_id FROM confirmation_operations c
            WHERE c.export_position IS NULL
          )
        `;
        await tx.$executeRaw`
          DELETE FROM confirmation_operations WHERE export_position IS NULL
        `;
        await tx.$executeRaw`
          DELETE FROM obligations WHERE id NOT IN (SELECT obligation_id FROM settlements)
        `;
        const deleted = await tx.$executeRaw`
          DELETE FROM student_snapshots WHERE mssv NOT IN (
            SELECT o.mssv FROM obligations o JOIN settlements s ON s.obligation_id = o.id
          )
        `;
        return deleted;
      }),
    );
  }

  async deleteObligation(studentId: StudentId): Promise<boolean> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        // Canonical lock order matching inDecisionTransaction: confirmation_operations -> obligations
        await tx.$queryRaw`
          SELECT c.bank_id, c.payment_id
          FROM confirmation_operations c
          JOIN obligations o ON (c.request_envelope->>'obligationId')::uuid = o.id
          WHERE o.mssv = ${studentId.value}
            AND o.status = 'OPEN'
            AND c.export_position IS NULL
          FOR UPDATE OF c
        `;
        const obligations = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM obligations WHERE mssv = ${studentId.value} AND status = 'OPEN' FOR UPDATE
        `;
        if (obligations.length === 0) return false;
        const obligationId = obligations[0]!.id;

        await tx.$executeRaw`
          DELETE FROM work_redrives WHERE work_id IN (
            SELECT w.id FROM work w
            JOIN confirmation_operations c ON c.bank_id = w.bank_id AND c.payment_id = w.payment_id
            WHERE (c.request_envelope->>'obligationId')::uuid = ${obligationId}::uuid
              AND c.export_position IS NULL
          )
        `;
        await tx.$executeRaw`
          DELETE FROM work WHERE (bank_id, payment_id) IN (
            SELECT c.bank_id, c.payment_id FROM confirmation_operations c
            WHERE (c.request_envelope->>'obligationId')::uuid = ${obligationId}::uuid
              AND c.export_position IS NULL
          )
        `;
        await tx.$executeRaw`
          DELETE FROM confirmation_operations
          WHERE (request_envelope->>'obligationId')::uuid = ${obligationId}::uuid
            AND export_position IS NULL
        `;

        const deleted = await tx.$executeRaw`
          DELETE FROM obligations WHERE id = ${obligationId}::uuid AND status = 'OPEN'
        `;
        return deleted > 0;
      }),
    );
  }
}
