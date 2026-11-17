import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client-student';
import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  StudentBulkImportSummary,
  StudentUnitOfWork,
} from '../../../application/ports/transactions/student.unit-of-work.port';
import { Student } from '../../../domain/student';
import type { StudentId } from '../../../domain/student-id';

type LockedStudentRow = {
  mssv: string;
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
  studentVersion: string;
  updatedAtUs: string;
};

function rowToProfile(row: LockedStudentRow): StudentProfile {
  return {
    mssv: row.mssv,
    fullName: row.fullName,
    faculty: row.faculty,
    enrollmentStatus: row.enrollmentStatus,
    studentVersion: Number(row.studentVersion),
    updatedAt: row.updatedAtUs,
  };
}

@Injectable()
export class PrismaStudentUnitOfWork implements StudentUnitOfWork {
  constructor(private readonly prisma: PrismaService) {}

  async createStudent(
    student: Student,
  ): Promise<{ kind: 'created'; profile: StudentProfile } | { kind: 'already_exists' }> {
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<LockedStudentRow[]>`
        INSERT INTO students (
          mssv,
          full_name,
          faculty,
          enrollment_status,
          student_version,
          created_at,
          updated_at
        )
        VALUES (
          ${student.mssv},
          ${student.fullName},
          ${student.faculty},
          ${student.enrollmentStatus},
          ${BigInt(student.studentVersion)},
          clock_timestamp(),
          clock_timestamp()
        )
        ON CONFLICT (mssv) DO NOTHING
        RETURNING
          mssv,
          full_name AS "fullName",
          faculty,
          enrollment_status AS "enrollmentStatus",
          student_version::text AS "studentVersion",
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
      `;
      const row = inserted[0];
      if (!row) {
        return { kind: 'already_exists' };
      }

      return { kind: 'created', profile: rowToProfile(row) };
    });
  }

  async updateStudent(
    studentId: StudentId,
    mutate: (student: Student) => {
      changed: boolean;
      eventType: 'student.profile-updated.v1' | 'student.status-changed.v1' | null;
    },
  ): Promise<{ kind: 'updated'; profile: StudentProfile } | { kind: 'not_found' }> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const locked = await this.lockByMssv(tx, studentId.value);
        if (!locked) {
          return { kind: 'not_found' };
        }

        const aggregate = Student.reconstitute({
          mssv: locked.mssv,
          fullName: locked.fullName,
          faculty: locked.faculty,
          enrollmentStatus: locked.enrollmentStatus,
          studentVersion: Number(locked.studentVersion),
        });

        const decision = mutate(aggregate);
        if (!decision.changed) {
          return { kind: 'updated', profile: rowToProfile(locked) };
        }

        const updatedRows = await tx.$queryRaw<LockedStudentRow[]>`
          UPDATE students
          SET
            full_name = ${aggregate.fullName},
            faculty = ${aggregate.faculty},
            enrollment_status = ${aggregate.enrollmentStatus},
            student_version = ${BigInt(aggregate.studentVersion)},
            updated_at = clock_timestamp()
          WHERE mssv = ${locked.mssv}
          RETURNING
            mssv,
            full_name AS "fullName",
            faculty,
            enrollment_status AS "enrollmentStatus",
            student_version::text AS "studentVersion",
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
        `;
        const updated = updatedRows[0];
        if (!updated) {
          return { kind: 'not_found' };
        }

        return { kind: 'updated', profile: rowToProfile(updated) };
      }),
    );
  }

  async bulkImport(items: Student[]): Promise<StudentBulkImportSummary> {
    if (items.length === 0) {
      return { createdCount: 0, updatedCount: 0, unchangedCount: 0, items: [] };
    }

    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        let createdCount = 0;
        let updatedCount = 0;
        let unchangedCount = 0;

        // Sort distinct MSSVs in ascending order so all row locks and inserts acquire in canonical order.
        const uniqueMssvs = [...new Set(items.map((item) => item.mssv))].sort();
        const existingRows = await this.lockManyByMssv(tx, uniqueMssvs);
        const stateByMssv = new Map<string, LockedStudentRow>(
          existingRows.map((row) => [row.mssv, row]),
        );

        // Identify the first candidate for each currently-missing MSSV in canonical ascending MSSV order.
        const firstCandidateByMissingMssv = new Map<string, Student>();
        for (const candidate of items) {
          if (
            !stateByMssv.has(candidate.mssv) &&
            !firstCandidateByMissingMssv.has(candidate.mssv)
          ) {
            firstCandidateByMissingMssv.set(candidate.mssv, candidate);
          }
        }

        const createdMssvs = new Set<string>();
        if (firstCandidateByMissingMssv.size > 0) {
          const sortedMissing = [...firstCandidateByMissingMssv.entries()]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, student]) => student);

          const insertMssvs = sortedMissing.map((s) => s.mssv);
          const insertNames = sortedMissing.map((s) => s.fullName);
          const insertFaculties = sortedMissing.map((s) => s.faculty);
          const insertStatuses = sortedMissing.map((s) => s.enrollmentStatus);

          const insertedRows = await tx.$queryRaw<LockedStudentRow[]>`
            INSERT INTO students (
              mssv, full_name, faculty, enrollment_status, student_version, created_at, updated_at
            )
            SELECT
              u.mssv,
              u.full_name,
              u.faculty,
              u.enrollment_status,
              1,
              clock_timestamp(),
              clock_timestamp()
            FROM unnest(
              ${insertMssvs}::text[],
              ${insertNames}::text[],
              ${insertFaculties}::text[],
              ${insertStatuses}::text[]
            ) AS u(mssv, full_name, faculty, enrollment_status)
            ORDER BY u.mssv ASC
            ON CONFLICT (mssv) DO NOTHING
            RETURNING
              mssv,
              full_name AS "fullName",
              faculty,
              enrollment_status AS "enrollmentStatus",
              student_version::text AS "studentVersion",
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
          `;

          for (const row of insertedRows) {
            createdMssvs.add(row.mssv);
            stateByMssv.set(row.mssv, row);
          }

          // Any missing MSSV not returned by ON CONFLICT DO NOTHING was concurrently inserted by another transaction;
          // lock those raced rows in ascending MSSV order and merge them via domain updateProfile.
          const racedMssvs = insertMssvs.filter((mssv) => !createdMssvs.has(mssv));
          if (racedMssvs.length > 0) {
            const racedRows = await this.lockManyByMssv(tx, racedMssvs);
            for (const row of racedRows) {
              stateByMssv.set(row.mssv, row);
            }
          }
        }

        const consumedCreatedMssv = new Set<string>();
        const dirtyByMssv = new Map<string, Student>();
        const itemMssvOrder: string[] = [];

        for (const candidate of items) {
          itemMssvOrder.push(candidate.mssv);
          if (createdMssvs.has(candidate.mssv) && !consumedCreatedMssv.has(candidate.mssv)) {
            consumedCreatedMssv.add(candidate.mssv);
            createdCount += 1;
            continue;
          }

          const currentAggregate =
            dirtyByMssv.get(candidate.mssv) ??
            (() => {
              const locked = stateByMssv.get(candidate.mssv);
              if (!locked) {
                throw new Error(`Student ${candidate.mssv} missing after bulk lock/insert`);
              }
              return Student.reconstitute({
                mssv: locked.mssv,
                fullName: locked.fullName,
                faculty: locked.faculty,
                enrollmentStatus: locked.enrollmentStatus,
                studentVersion: Number(locked.studentVersion),
              });
            })();

          const delta = currentAggregate.updateProfile({
            fullName: candidate.fullName,
            faculty: candidate.faculty,
            enrollmentStatus: candidate.enrollmentStatus,
          });
          if (!delta.changed) {
            unchangedCount += 1;
            continue;
          }

          updatedCount += 1;
          dirtyByMssv.set(candidate.mssv, currentAggregate);
        }

        if (dirtyByMssv.size > 0) {
          const sortedDirty = [...dirtyByMssv.entries()]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, student]) => student);

          const updateMssvs = sortedDirty.map((s) => s.mssv);
          const updateNames = sortedDirty.map((s) => s.fullName);
          const updateFaculties = sortedDirty.map((s) => s.faculty);
          const updateStatuses = sortedDirty.map((s) => s.enrollmentStatus);
          const updateVersions = sortedDirty.map((s) => BigInt(s.studentVersion));

          const updatedRows = await tx.$queryRaw<LockedStudentRow[]>`
            UPDATE students s
            SET
              full_name = u.full_name,
              faculty = u.faculty,
              enrollment_status = u.enrollment_status,
              student_version = u.student_version,
              updated_at = clock_timestamp()
            FROM unnest(
              ${updateMssvs}::text[],
              ${updateNames}::text[],
              ${updateFaculties}::text[],
              ${updateStatuses}::text[],
              ${updateVersions}::bigint[]
            ) AS u(mssv, full_name, faculty, enrollment_status, student_version)
            WHERE s.mssv = u.mssv
            RETURNING
              s.mssv AS mssv,
              s.full_name AS "fullName",
              s.faculty AS faculty,
              s.enrollment_status AS "enrollmentStatus",
              s.student_version::text AS "studentVersion",
              to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
          `;

          for (const row of updatedRows) {
            stateByMssv.set(row.mssv, row);
          }
        }

        const profiles = itemMssvOrder.map((mssv) => {
          const row = stateByMssv.get(mssv);
          if (!row) {
            throw new Error(`Missing persisted profile for student ${mssv}`);
          }
          return rowToProfile(row);
        });

        return { createdCount, updatedCount, unchangedCount, items: profiles };
      }),
    );
  }

  private async lockByMssv(
    tx: Prisma.TransactionClient,
    normalizedMssv: string,
  ): Promise<LockedStudentRow | null> {
    const rows = await tx.$queryRaw<LockedStudentRow[]>`
      SELECT
        mssv,
        full_name AS "fullName",
        faculty,
        enrollment_status AS "enrollmentStatus",
        student_version::text AS "studentVersion",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
      FROM students
      WHERE mssv = ${normalizedMssv}
      FOR NO KEY UPDATE
    `;
    return rows[0] ?? null;
  }

  private async lockManyByMssv(
    tx: Prisma.TransactionClient,
    sortedMssvs: string[],
  ): Promise<LockedStudentRow[]> {
    if (sortedMssvs.length === 0) return [];
    return tx.$queryRaw<LockedStudentRow[]>`
      SELECT
        mssv,
        full_name AS "fullName",
        faculty,
        enrollment_status AS "enrollmentStatus",
        student_version::text AS "studentVersion",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
      FROM students
      WHERE mssv = ANY(${sortedMssvs}::text[])
      ORDER BY mssv ASC
      FOR NO KEY UPDATE
    `;
  }

  async deleteStudent(studentId: StudentId): Promise<boolean> {
    const affected = await this.prisma.$executeRaw`
      DELETE FROM students
      WHERE mssv = ${studentId.value}
    `;
    return affected > 0;
  }

  async clearAllStudents(): Promise<number> {
    const affected = await this.prisma.$executeRaw`
      DELETE FROM students
    `;
    return affected;
  }
}
