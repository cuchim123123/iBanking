import type { StudentSnapshot, StudentSnapshotDetails } from '../../student-snapshot';
import type { StudentId } from '../../../domain/student-id';
import type { TuitionObligation } from '../../../domain/tuition-obligation';

export const OBLIGATION_ADMIN_UOW_PORT = Symbol('OBLIGATION_ADMIN_UOW_PORT');

export interface StudentSnapshotSyncSummary {
  readonly received: number;
  readonly applied: number;
  readonly staleSkipped: number;
}

export interface ObligationTarget {
  readonly obligationId: string;
  readonly version: string;
}

export interface LockedObligationRecord {
  readonly obligation: TuitionObligation;
  readonly tuitionVersion: bigint;
}

export interface ObligationAdminTxContext {
  lockStudentSnapshot(studentId: StudentId): Promise<StudentSnapshotDetails | null>;
  lockObligation(
    studentId: StudentId,
    obligationId?: string,
  ): Promise<LockedObligationRecord | null>;
  insertObligation(obligation: TuitionObligation): Promise<void>;
  updateObligation(obligation: TuitionObligation, nextTuitionVersion: bigint): Promise<void>;
  deleteObligation(obligation: TuitionObligation): Promise<void>;
}

export interface ObligationAdminUnitOfWork {
  inObligationTransaction<T>(work: (ctx: ObligationAdminTxContext) => Promise<T>): Promise<T>;

  deleteStudent(studentId: StudentId): Promise<boolean>;

  clearAllStudents(): Promise<number>;
}

export const STUDENT_SNAPSHOT_SYNC_PORT = Symbol('STUDENT_SNAPSHOT_SYNC_PORT');

export interface StudentSnapshotSyncPort {
  syncStudentSnapshots(profiles: readonly StudentSnapshot[]): Promise<StudentSnapshotSyncSummary>;
}
