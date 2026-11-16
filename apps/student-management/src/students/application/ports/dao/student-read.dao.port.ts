import type { StudentProfile } from '@ibanking/contracts/student';
import type { StudentId } from '../../../domain/student-id';

export const STUDENT_READ_PORT = Symbol('STUDENT_READ_PORT');

export interface StudentReadPort {
  findByMssv(mssv: StudentId): Promise<StudentProfile | null>;
  listStudents(limit?: number): Promise<StudentProfile[]>;
}
