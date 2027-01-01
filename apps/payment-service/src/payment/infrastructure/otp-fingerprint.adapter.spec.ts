import { expect, it } from 'vitest';
import { HmacOtpFingerprint } from './otp-fingerprint.adapter';

it('keeps the persisted VERIFY fingerprint including leading zeroes', () => {
  const adapter = new HmacOtpFingerprint('pass8-compatibility-key');
  expect(adapter.fingerprint('payment-1', '000012').toString('hex')).toBe(
    'fa41c698e176b914f15672d2fe5ce1dd5a90cc8fdecd67d74e3b013999ee6c1c',
  );
});
