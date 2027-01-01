import { createHmac } from 'node:crypto';
import type { OtpFingerprintPort } from '../application/ports/otp-verification.port';

export class HmacOtpFingerprint implements OtpFingerprintPort {
  constructor(private readonly key: string) {}
  fingerprint(paymentId: string, otp: string): Buffer {
    return createHmac('sha256', this.key)
      .update(JSON.stringify(['verify', paymentId, otp]))
      .digest();
  }
}
