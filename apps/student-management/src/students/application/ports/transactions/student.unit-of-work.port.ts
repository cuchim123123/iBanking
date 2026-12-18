import type { StudentProfile } from '../../student-profile';
import type { Student } from '../../../domain/student';
import type { StudentId } from '../../../domain/student-id';

export const STUDENT_UOW_PORT = Symbol('STUDENT_UOW_PORT');

export interface StudentImportTransaction {
  lockStudents(mssvs: readonly string[]): Promise<StudentProfile[]>;
  insertMissing(students: readonly Student[]): Promise<StudentProfile[]>;
  saveProfiles(students: readonly Student[]): Promise<StudentProfile[]>;
}

export interface StudentUnitOfWork {
  createStudent(
    student: Student,
  ): Promise<{ kind: 'created'; profile: StudentProfile } | { kind: 'already_exists' }>;

  updateStudent(
    studentId: StudentId,
    mutate: (student: Student) => { readonly changed: boolean },
  ): Promise<{ kind: 'updated'; profile: StudentProfile } | { kind: 'not_found' }>;

  inImportTransaction<T>(work: (tx: StudentImportTransaction) => Promise<T>): Promise<T>;

  deleteStudent(studentId: StudentId): Promise<boolean>;

  clearAllStudents(): Promise<number>;
}
