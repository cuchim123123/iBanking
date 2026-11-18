export function normalizePublicPaymentStatus(
  status: 'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED',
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
