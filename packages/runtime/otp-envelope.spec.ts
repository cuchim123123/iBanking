import { describe, expect, it } from 'vitest';
import { openOtpEnvelope, sealOtpEnvelope } from './otp-envelope';

describe('OTP Envelope Crypto', () => {
  const hmacKey = 'super-secret-otp-encryption-key-32-chars';
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const otp = '849201';

  it('seals and opens OTP envelope successfully with matching key and paymentId', () => {
    const sealed = sealOtpEnvelope(hmacKey, paymentId, otp);
    expect(sealed).toBeInstanceOf(Buffer);

    const opened = openOtpEnvelope(hmacKey, paymentId, sealed);
    expect(opened).toBe(otp);
  });

  it('fails decryption if paymentId AAD does not match', () => {
    const sealed = sealOtpEnvelope(hmacKey, paymentId, otp);
    const wrongPaymentId = '22222222-2222-4222-8222-222222222222';

    expect(() => openOtpEnvelope(hmacKey, wrongPaymentId, sealed)).toThrow();
  });

  it('fails decryption if secret key does not match', () => {
    const sealed = sealOtpEnvelope(hmacKey, paymentId, otp);
    const wrongKey = 'wrong-secret-key-at-least-32-characters!';

    expect(() => openOtpEnvelope(wrongKey, paymentId, sealed)).toThrow();
  });

  it('fails on truncated envelope buffer', () => {
    const truncated = Buffer.from([1, 2, 3]);
    expect(() => openOtpEnvelope(hmacKey, paymentId, truncated)).toThrow(
      'Malformed encrypted OTP envelope',
    );
  });
});
