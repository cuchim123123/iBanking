import type { StudentSnapshot } from '../../student-snapshot';
import type { StudentId } from '../../../domain/student-id';

export const STUDENT_DIRECTORY_PORT = Symbol('STUDENT_DIRECTORY_PORT');

export type StudentDirectoryLookupResult =
  { kind: 'found'; profile: StudentSnapshot } | { kind: 'not_found' } | { kind: 'unavailable' };

export type StudentDirectoryPage =
  { kind: 'ok'; profiles: StudentSnapshot[]; nextCursor: string | null } | { kind: 'unavailable' };

export interface StudentDirectoryPort {
  findByMssv(studentId: StudentId): Promise<StudentDirectoryLookupResult>;
  listPage(options: { updatedAfter?: string; afterMssv?: string }): Promise<StudentDirectoryPage>;
}
