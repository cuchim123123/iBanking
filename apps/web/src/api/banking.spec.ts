import { describe, expect, it } from 'vitest';
import {
  BankingApiError,
  describeError,
  isUnauthorizedError,
  normalizeStudentId,
  paymentSchema,
  shouldRefreshStatusOnVerifyError,
} from './banking';

describe('Web banking API helpers and schemas', () => {
  it('parses payment status snapshots with optional failureCode and otpExpiresAt', () => {
    const failed = paymentSchema.parse({
      status: 'FAILED',
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      failureCode: 'OBLIGATION_CHANGED',
      otpExpiresAt: '2026-11-15T08:15:30.123456Z',
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.failureCode).toBe('OBLIGATION_CHANGED');
    expect(failed.otpExpiresAt).toBe('2026-11-15T08:15:30.123456Z');

    const minimal = paymentSchema.parse({
      status: 'PENDING_OTP',
      deliveryStatus: 'FAILED',
    });
    expect(minimal.deliveryStatus).toBe('FAILED');
    expect(minimal.failureCode).toBeUndefined();
  });

  it('rejects whitespace-only and overly long student IDs before dispatching HTTP requests', () => {
    expect(normalizeStudentId('  52200042  ')).toBe('52200042');
    expect(() => normalizeStudentId('   ')).toThrow('Enter a valid student ID.');
    expect(() => normalizeStudentId('x'.repeat(65))).toThrow('Enter a valid student ID.');
  });

  it('identifies 401 session expiry and terminal OTP verification error codes', () => {
    const expiredSession = new BankingApiError('Authentication required', 401, 'UNAUTHENTICATED');
    expect(isUnauthorizedError(expiredSession)).toBe(true);
    expect(describeError(expiredSession)).toBe('Authentication required');

    expect(
      shouldRefreshStatusOnVerifyError(
        new BankingApiError('OTP locked', 429, 'OTP_ATTEMPTS_EXCEEDED'),
      ),
    ).toBe(true);
    expect(
      shouldRefreshStatusOnVerifyError(new BankingApiError('OTP expired', 422, 'OTP_EXPIRED')),
    ).toBe(true);
    expect(
      shouldRefreshStatusOnVerifyError(
        new BankingApiError('Already finalized', 409, 'PAYMENT_ALREADY_FINALIZED'),
      ),
    ).toBe(true);
    expect(
      shouldRefreshStatusOnVerifyError(new BankingApiError('Wrong OTP', 422, 'OTP_INVALID')),
    ).toBe(false);
  });
});
