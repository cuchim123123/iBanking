import type { StudentProfile } from '@ibanking/contracts/student';
import type { Student } from '../../../domain/student';
import type { StudentId } from '../../../domain/student-id';

export const STUDENT_UOW_PORT = Symbol('STUDENT_UOW_PORT');

export interface StudentBulkImportSummary {
  readonly createdCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly items: StudentProfile[];
}

export interface StudentUnitOfWork {
  createStudent(
    student: Student,
  ): Promise<{ kind: 'created'; profile: StudentProfile } | { kind: 'already_exists' }>;

  updateStudent(
    studentId: StudentId,
    mutate: (student: Student) => {
      changed: boolean;
      eventType: 'student.profile-updated.v1' | 'student.status-changed.v1' | null;
    },
  ): Promise<{ kind: 'updated'; profile: StudentProfile } | { kind: 'not_found' }>;

  bulkImport(items: Student[]): Promise<StudentBulkImportSummary>;

  deleteStudent(studentId: StudentId): Promise<boolean>;

  clearAllStudents(): Promise<number>;
}
