import { Injectable } from '@nestjs/common';
import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  StudentListFilter,
  StudentReadPort,
} from '../../../application/ports/dao/student-read.dao.port';
import type { StudentId } from '../../../domain/student-id';

type StudentRow = {
  mssv: string;
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
  studentVersion: string;
  updatedAtUs: string;
};

function mapRow(row: StudentRow): StudentProfile {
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
export class PrismaStudentDao implements StudentReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async findByMssv(mssv: StudentId): Promise<StudentProfile | null> {
    const rows = await this.prisma.$queryRaw<StudentRow[]>`
      SELECT
        mssv,
        full_name AS "fullName",
        faculty,
        enrollment_status AS "enrollmentStatus",
        student_version::text AS "studentVersion",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
      FROM students
      WHERE mssv = ${mssv.value}
      LIMIT 1
    `;
    const row = rows[0];
    return row ? mapRow(row) : null;
  }

  async listStudents(filter?: StudentListFilter): Promise<StudentProfile[]> {
    const limit = filter?.limit ?? 500;
    const updatedAfter = filter?.updatedAfter;
    const rows = updatedAfter
      ? await this.prisma.$queryRaw<StudentRow[]>`
          SELECT
            mssv,
            full_name AS "fullName",
            faculty,
            enrollment_status AS "enrollmentStatus",
            student_version::text AS "studentVersion",
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
          FROM students
          WHERE updated_at >= ${updatedAfter}::timestamptz
          ORDER BY updated_at ASC, mssv ASC
          LIMIT ${limit}
        `
      : await this.prisma.$queryRaw<StudentRow[]>`
          SELECT
            mssv,
            full_name AS "fullName",
            faculty,
            enrollment_status AS "enrollmentStatus",
            student_version::text AS "studentVersion",
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
          FROM students
          ORDER BY mssv ASC
          LIMIT ${limit}
        `;
    return rows.map(mapRow);
  }
}
