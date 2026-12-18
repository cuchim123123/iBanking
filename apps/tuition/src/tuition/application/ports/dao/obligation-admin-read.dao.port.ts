import type { ObligationStatus } from '../../../domain/tuition-obligation';
import type { SnapshotEnrollmentStatus } from '../../student-snapshot';

export type ObligationAdminView = {
  mssv: string;
  fullName: string;
  faculty?: string;
  enrollmentStatus?: SnapshotEnrollmentStatus;
  obligation: {
    obligationId: string;
    amountVnd: string;
    version: string;
    status: ObligationStatus;
  } | null;
};

export type TuitionDurabilityRow = {
  payment_id: string | null;
  obligation_id: string;
  mssv: string;
  obligation_status: string;
  amount_vnd: string;
  version: string;
  confirmation_outcome: string | null;
  accept_until: string | null;
  settlement_id: string | null;
  export_position: string | null;
  decide_status: string | null;
  decide_attempts: number | null;
  callback_status: string | null;
  callback_attempts: number | null;
  accepted_at: string | null;
};

export const OBLIGATION_ADMIN_READ_PORT = Symbol('OBLIGATION_ADMIN_READ_PORT');

export interface ObligationAdminReadPort {
  listStudentObligations(): Promise<ObligationAdminView[]>;
  inspectDurability(paymentId?: string): Promise<TuitionDurabilityRow[]>;
}
