import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client-student';
import type { StudentProfile } from '../../../application/student-profile';
import type { EnrollmentStatus } from '../../../domain/entities/student.entity';
import { runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  StudentUnitOfWork,
  StudentImportTransaction,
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
    mutate: (student: Student) => { readonly changed: boolean },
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

  inImportTransaction<T>(work: (tx: StudentImportTransaction) => Promise<T>): Promise<T> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction((tx) =>
        work({
          lockStudents: async (mssvs) => (await this.lockManyByMssv(tx, mssvs)).map(rowToProfile),
          insertMissing: (students) => this.insertMissing(tx, students),
          saveProfiles: (students) => this.saveProfiles(tx, students),
        }),
      ),
    );
  }

  private async insertMissing(tx: Prisma.TransactionClient, students: readonly Student[]) {
    const insertMssvs = students.map((student) => student.mssv);
    const insertNames = students.map((student) => student.fullName);
    const insertFaculties = students.map((student) => student.faculty);
    const insertStatuses = students.map((student) => student.enrollmentStatus);
    const inserted = await tx.$queryRaw<LockedStudentRow[]>`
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
    return inserted.map(rowToProfile);
  }

  private async saveProfiles(tx: Prisma.TransactionClient, students: readonly Student[]) {
    const updateMssvs = students.map((student) => student.mssv);
    const updateNames = students.map((student) => student.fullName);
    const updateFaculties = students.map((student) => student.faculty);
    const updateStatuses = students.map((student) => student.enrollmentStatus);
    const updateVersions = students.map((student) => BigInt(student.studentVersion));
    const updated = await tx.$queryRaw<LockedStudentRow[]>`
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
    return updated.map(rowToProfile);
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
    sortedMssvs: readonly string[],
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
