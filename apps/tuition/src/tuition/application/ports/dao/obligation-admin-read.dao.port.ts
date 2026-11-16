import type { EnrollmentStatus } from '@ibanking/contracts/student';
import type { ObligationStatus } from '../../../domain/tuition-obligation';

export type ObligationAdminView = {
  mssv: string;
  fullName: string;
  faculty?: string;
  enrollmentStatus?: EnrollmentStatus;
  obligation: {
    obligationId: string;
    amountVnd: string;
    version: string;
    status: ObligationStatus;
  } | null;
};

export const OBLIGATION_ADMIN_READ_PORT = Symbol('OBLIGATION_ADMIN_READ_PORT');

export interface ObligationAdminReadPort {
  listStudentObligations(): Promise<ObligationAdminView[]>;
}
