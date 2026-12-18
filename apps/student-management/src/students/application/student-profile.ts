import type { EnrollmentStatus, StudentProfileFields } from '../domain/entities/student.entity';

export interface StudentProfile extends StudentProfileFields {
  mssv: string;
  enrollmentStatus: EnrollmentStatus;
  studentVersion: number;
  updatedAt: string;
}

export interface StudentRegistration extends StudentProfileFields {
  mssv: string;
}

export interface StudentBulkImportSummary {
  readonly createdCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly items: StudentProfile[];
}
