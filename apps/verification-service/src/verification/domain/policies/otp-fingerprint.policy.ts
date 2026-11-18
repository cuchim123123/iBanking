import { createHmac } from 'node:crypto';

/**
 * Computes deterministic HMAC-SHA256 fingerprint for OTP challenge code.
 */
export function computeOtpFingerprint(otpKey: string, code: string): Buffer {
  return createHmac('sha256', otpKey).update(`code:${code.trim()}`).digest();
}
