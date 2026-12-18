import type { PublicPaymentStatus, StoredPaymentStatus } from '../ports/payment-read-views';

export function normalizePublicPaymentStatus(
  status: StoredPaymentStatus,
  otpExpiresAt: Date | null,
  now: Date = new Date(),
): PublicPaymentStatus {
  if (status === 'PENDING_OTP' && otpExpiresAt && otpExpiresAt <= now) {
    return 'EXPIRED';
  }
  if (status === 'AWAITING_UNIVERSITY') {
    return 'PROCESSING';
  }
  return status;
}
