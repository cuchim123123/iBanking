import type { PaymentStatus } from '../../domain/payment.types';

export function normalizePublicPaymentStatus(
  status: PaymentStatus,
  otpExpiresAt: Date,
  now: Date = new Date(),
): 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' {
  if (status === 'PENDING_OTP' && otpExpiresAt <= now) {
    return 'EXPIRED';
  }
  if (status === 'AWAITING_UNIVERSITY') {
    return 'PROCESSING';
  }
  return status;
}
