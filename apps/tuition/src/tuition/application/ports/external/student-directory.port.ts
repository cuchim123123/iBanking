import type { StudentProfile } from '@ibanking/contracts/student';
import type { StudentId } from '../../../domain/student-id';

export const STUDENT_DIRECTORY_PORT = Symbol('STUDENT_DIRECTORY_PORT');

export type StudentDirectoryLookupResult =
  { kind: 'found'; profile: StudentProfile } | { kind: 'not_found' } | { kind: 'unavailable' };

export type StudentDirectoryListResult =
  { kind: 'ok'; profiles: StudentProfile[] } | { kind: 'unavailable' };

export interface StudentDirectoryPort {
  findByMssv(studentId: StudentId): Promise<StudentDirectoryLookupResult>;
  listAll(options?: { updatedAfter?: string }): Promise<StudentDirectoryListResult>;
}
