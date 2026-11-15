import { describe, expect, it } from 'vitest';
import { openOtpEnvelope, sealOtpEnvelope } from './otp-envelope';

const testKey = 'dev_otp_hmac_secret_for_local_compose_only';
const paymentId = '11111111-1111-4111-8111-111111111111';

describe('otp-envelope AES-256-GCM sealing', () => {
  it('seals and opens a 6-digit OTP bound to its payment ID without storing plaintext', () => {
    const sealed = sealOtpEnvelope(testKey, paymentId, '482910');

    expect(sealed.toString('utf8')).not.toContain('482910');
    expect(openOtpEnvelope(testKey, paymentId, sealed)).toBe('482910');
  });

  it('rejects opening the envelope for a mismatched payment ID or tampered payload', () => {
    const sealed = sealOtpEnvelope(testKey, paymentId, '482910');

    expect(() =>
      openOtpEnvelope(testKey, '22222222-2222-4222-8222-222222222222', sealed),
    ).toThrow();

    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => openOtpEnvelope(testKey, paymentId, tampered)).toThrow();
  });
});
