import type { StudentProfile } from '@ibanking/contracts/student';
import type { StudentId } from '../../../domain/student-id';
import type { TuitionFee } from '../../../domain/tuition-fee';
import type { ObligationAdminView } from '../dao/obligation-admin-read.dao.port';

export const OBLIGATION_ADMIN_UOW_PORT = Symbol('OBLIGATION_ADMIN_UOW_PORT');

export interface StudentSnapshotSyncSummary {
  readonly received: number;
  readonly applied: number;
  readonly staleSkipped: number;
}

export interface ObligationAdminUnitOfWork {
  syncStudentSnapshot(profile: StudentProfile): Promise<boolean>;

  syncStudentSnapshots(profiles: StudentProfile[]): Promise<StudentSnapshotSyncSummary>;

  upsertOpenObligation(params: {
    studentId: StudentId;
    newObligationId: string;
    amount: TuitionFee;
  }): Promise<
    { kind: 'created' | 'updated'; student: ObligationAdminView } | { kind: 'student_not_found' }
  >;

  deleteStudent(studentId: StudentId): Promise<boolean>;

  clearAllStudents(): Promise<number>;

  deleteObligation(studentId: StudentId): Promise<boolean>;

  markObligationPaid(params: {
    studentId: StudentId;
  }): Promise<
    | { kind: 'updated'; student: ObligationAdminView }
    | { kind: 'obligation_not_found' }
    | { kind: 'already_paid'; student: ObligationAdminView }
  >;
}
