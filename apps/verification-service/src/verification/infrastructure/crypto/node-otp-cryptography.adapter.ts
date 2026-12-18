import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { openOtpEnvelope, sealOtpEnvelope } from '@ibanking/runtime/otp-envelope';
import type { OtpCryptographyPort } from '../../application/ports/otp-cryptography.port';
import { createHmac } from 'node:crypto';

/**
 * Computes deterministic HMAC-SHA256 fingerprint for OTP challenge code.
 */
export function computeOtpFingerprint(otpKey: string, code: string): Buffer {
  return createHmac('sha256', otpKey).update(`code:${code.trim()}`).digest();
}

export class NodeOtpCryptography implements OtpCryptographyPort {
  constructor(private readonly key: string) {}

  allocate(paymentId: string) {
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    return {
      challengeId: randomUUID(),
      fingerprintHex: this.fingerprint(code).toString('hex'),
      encryptedOtpBase64: sealOtpEnvelope(this.key, paymentId, code).toString('base64'),
    };
  }

  fingerprint(code: string): Buffer {
    return computeOtpFingerprint(this.key, code);
  }

  fingerprintsMatch(a: Buffer, b: Buffer): boolean {
    return a.length === b.length && timingSafeEqual(a, b);
  }

  open(paymentId: string, encrypted: Buffer): string {
    return openOtpEnvelope(this.key, paymentId, encrypted);
  }
}
