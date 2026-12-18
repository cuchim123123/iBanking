export type PublicPaymentStatus = 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
export type StoredPaymentStatus = PublicPaymentStatus | 'AWAITING_UNIVERSITY';
export type OtpDeliveryStatus = 'REQUESTED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';
export type ReceiptDeliveryStatus =
  'NOT_QUEUED' | 'QUEUED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';

export interface PaymentReadEnrichment {
  mssv?: string | null;
  studentName?: string | null;
  studentCurrentName?: string | null;
  faculty?: string | null;
  enrollmentStatus?: 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN' | null;
  tuitionStatus?: 'OPEN' | 'CONFIRMING' | 'PAID' | 'REJECTED' | 'CLOSED' | null;
  journalId?: string | null;
  enrichmentSource?: 'CONSOLIDATED_MONGO' | 'WRITE_DB_FALLBACK';
}
