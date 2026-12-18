import type { StudentProfile } from '../../student-profile';
import type { StudentId } from '../../../domain/student-id';

export const STUDENT_READ_PORT = Symbol('STUDENT_READ_PORT');

export interface StudentListFilter {
  readonly limit?: number;
  readonly updatedAfter?: string;
  readonly afterMssv?: string;
}

export interface StudentReadPort {
  findByMssv(mssv: StudentId): Promise<StudentProfile | null>;
  listStudents(
    filter?: StudentListFilter,
  ): Promise<{ items: StudentProfile[]; nextCursor: string | null }>;
}
