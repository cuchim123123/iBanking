import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateOtp } from '../dist/apps/banking/src/payments/domain/otp.js';

test('OTP expires at the exact boundary and locks on the configured final attempt', () => {
  const expiresAt = new Date('2026-01-01T00:00:00.000Z');
  assert.equal(evaluateOtp({ now: expiresAt, expiresAt, matches: true, failedAttempts: 0, attemptLimit: 5 }), 'EXPIRED');
  const now = new Date(expiresAt.getTime() - 1);
  assert.equal(evaluateOtp({ now, expiresAt, matches: false, failedAttempts: 4, attemptLimit: 5 }), 'LOCKED');
});
