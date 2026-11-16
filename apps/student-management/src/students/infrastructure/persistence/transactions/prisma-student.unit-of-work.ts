import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client-student';
import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import { PrismaService } from '../../../../database/prisma.service';
import { appendStudentOutboxEvent } from '../../../../database/student-outbox.writer';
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

      await appendStudentOutboxEvent(tx, {
        eventType: 'student.registered.v1',
        mssv: row.mssv,
        fullName: row.fullName,
        faculty: row.faculty,
        enrollmentStatus: row.enrollmentStatus,
        studentVersion: Number(row.studentVersion),
        updatedAtUs: row.updatedAtUs,
      });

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
    return this.prisma.$transaction(async (tx) => {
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
      if (!decision.changed || !decision.eventType) {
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

      await appendStudentOutboxEvent(tx, {
        eventType: decision.eventType,
        mssv: updated.mssv,
        fullName: updated.fullName,
        faculty: updated.faculty,
        enrollmentStatus: updated.enrollmentStatus,
        studentVersion: Number(updated.studentVersion),
        updatedAtUs: updated.updatedAtUs,
      });

      return { kind: 'updated', profile: rowToProfile(updated) };
    });
  }

  async bulkImport(items: Student[]): Promise<StudentBulkImportSummary> {
    return this.prisma.$transaction(async (tx) => {
      let createdCount = 0;
      let updatedCount = 0;
      let unchangedCount = 0;
      const profiles: StudentProfile[] = [];

      for (const candidate of items) {
        const locked = await this.lockByMssv(tx, candidate.mssv);
        if (!locked) {
          const inserted = await tx.$queryRaw<LockedStudentRow[]>`
            INSERT INTO students (
              mssv, full_name, faculty, enrollment_status, student_version, created_at, updated_at
            )
            VALUES (
              ${candidate.mssv},
              ${candidate.fullName},
              ${candidate.faculty},
              ${candidate.enrollmentStatus},
              1,
              clock_timestamp(),
              clock_timestamp()
            )
            RETURNING
              mssv,
              full_name AS "fullName",
              faculty,
              enrollment_status AS "enrollmentStatus",
              student_version::text AS "studentVersion",
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
          `;
          const row = inserted[0]!;
          await appendStudentOutboxEvent(tx, {
            eventType: 'student.registered.v1',
            mssv: row.mssv,
            fullName: row.fullName,
            faculty: row.faculty,
            enrollmentStatus: row.enrollmentStatus,
            studentVersion: Number(row.studentVersion),
            updatedAtUs: row.updatedAtUs,
          });
          createdCount += 1;
          profiles.push(rowToProfile(row));
          continue;
        }

        const existing = Student.reconstitute({
          mssv: locked.mssv,
          fullName: locked.fullName,
          faculty: locked.faculty,
          enrollmentStatus: locked.enrollmentStatus,
          studentVersion: Number(locked.studentVersion),
        });
        const delta = existing.updateProfile({
          fullName: candidate.fullName,
          faculty: candidate.faculty,
          enrollmentStatus: candidate.enrollmentStatus,
        });
        if (!delta.changed || !delta.eventType) {
          unchangedCount += 1;
          profiles.push(rowToProfile(locked));
          continue;
        }

        const updatedRows = await tx.$queryRaw<LockedStudentRow[]>`
          UPDATE students
          SET
            full_name = ${existing.fullName},
            faculty = ${existing.faculty},
            enrollment_status = ${existing.enrollmentStatus},
            student_version = ${BigInt(existing.studentVersion)},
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
        const row = updatedRows[0]!;
        await appendStudentOutboxEvent(tx, {
          eventType: delta.eventType,
          mssv: row.mssv,
          fullName: row.fullName,
          faculty: row.faculty,
          enrollmentStatus: row.enrollmentStatus,
          studentVersion: Number(row.studentVersion),
          updatedAtUs: row.updatedAtUs,
        });
        updatedCount += 1;
        profiles.push(rowToProfile(row));
      }

      return { createdCount, updatedCount, unchangedCount, items: profiles };
    });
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
      WHERE upper(mssv) = ${normalizedMssv}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }
}
