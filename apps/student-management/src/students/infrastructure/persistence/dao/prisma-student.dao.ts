import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client-student';
import type { StudentProfile } from '../../../application/student-profile';
import type { EnrollmentStatus } from '../../../domain/entities/student.entity';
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

  async listStudents({ limit, updatedAfter, afterMssv }: StudentListFilter = {}) {
    const pageSize = limit ?? 500;
    const legacyIncrementalOrder = limit === undefined && updatedAfter !== undefined;
    const rows = await this.prisma.$queryRaw<StudentRow[]>`
      SELECT
        mssv, full_name AS "fullName", faculty, enrollment_status AS "enrollmentStatus",
        student_version::text AS "studentVersion",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtUs"
      FROM students
      WHERE TRUE
        ${updatedAfter ? Prisma.sql`AND updated_at >= ${updatedAfter}::timestamptz` : Prisma.empty}
        ${afterMssv === undefined ? Prisma.empty : Prisma.sql`AND mssv > ${afterMssv}`}
      ORDER BY ${legacyIncrementalOrder ? Prisma.sql`updated_at ASC, ` : Prisma.empty}mssv ASC
      LIMIT ${pageSize + 1}
    `;
    const items = rows.slice(0, pageSize).map(mapRow);
    return { items, nextCursor: rows.length > pageSize ? items.at(-1)!.mssv : null };
  }
}
