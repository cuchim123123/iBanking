import type { EnrollmentStatus, StudentProfile } from '@ibanking/contracts/student';
import type { StudentId } from '../../../domain/student-id';
import type { TuitionObligation } from '../../../domain/tuition-obligation';

export const OBLIGATION_ADMIN_UOW_PORT = Symbol('OBLIGATION_ADMIN_UOW_PORT');

export interface StudentSnapshotSyncSummary {
  readonly received: number;
  readonly applied: number;
  readonly staleSkipped: number;
}

export interface LockedStudentSnapshotRecord {
  readonly mssv: string;
  readonly fullName: string;
  readonly faculty: string;
  readonly enrollmentStatus: EnrollmentStatus;
}

export interface LockedObligationRecord {
  readonly obligation: TuitionObligation;
  readonly tuitionVersion: number;
}

export interface ObligationAdminTxContext {
  lockStudentSnapshot(studentId: StudentId): Promise<LockedStudentSnapshotRecord | null>;
  findLockedObligations(studentId: StudentId): Promise<LockedObligationRecord[]>;
  insertObligation(obligation: TuitionObligation): Promise<void>;
  updateObligation(obligation: TuitionObligation, nextTuitionVersion: number): Promise<void>;
}

export interface ObligationAdminUnitOfWork {
  syncStudentSnapshot(profile: StudentProfile): Promise<boolean>;

  syncStudentSnapshots(profiles: StudentProfile[]): Promise<StudentSnapshotSyncSummary>;

  inObligationTransaction<T>(work: (ctx: ObligationAdminTxContext) => Promise<T>): Promise<T>;

  deleteStudent(studentId: StudentId): Promise<boolean>;

  clearAllStudents(): Promise<number>;

  deleteObligation(studentId: StudentId): Promise<boolean>;
}
