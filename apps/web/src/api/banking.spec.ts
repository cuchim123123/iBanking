import { describe, expect, it } from 'vitest';
import {
  balanceSchema,
  BankingApiError,
  describeError,
  isOtpReissueRequiredError,
  isUnauthorizedError,
  normalizeStudentId,
  paymentSchema,
  shouldRefreshStatusOnVerifyError,
  tuitionSchema,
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

  it('normalizes lowercase MSSV to uppercase and rejects whitespace-only, embedded-whitespace, and overly long student IDs', () => {
    expect(normalizeStudentId('  demo001  ')).toBe('DEMO001');
    expect(() => normalizeStudentId('DEMO 001')).toThrow('Enter a valid student ID.');
    expect(() => normalizeStudentId('   ')).toThrow('Enter a valid student ID.');
    expect(() => normalizeStudentId('x'.repeat(65))).toThrow('Enter a valid student ID.');
  });

  it('enforces shared int64 bounds and positive tuition constraints in response schemas', () => {
    expect(
      balanceSchema.safeParse({
        postedBalanceVnd: '0',
        availableBalanceVnd: '0',
      }).success,
    ).toBe(true);
    expect(
      balanceSchema.safeParse({
        postedBalanceVnd: '9223372036854775808',
        availableBalanceVnd: '0',
      }).success,
    ).toBe(false);
    expect(
      tuitionSchema.safeParse({
        student: { studentId: 'DEMO001', fullName: 'Demo Student' },
        invoice: {
          invoiceId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
          amountVnd: '0',
          status: 'UNPAID',
        },
      }).success,
    ).toBe(false);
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
    expect(
      isOtpReissueRequiredError(
        new BankingApiError('Needs fresh OTP', 409, 'OTP_REISSUE_REQUIRED'),
      ),
    ).toBe(true);
    expect(isOtpReissueRequiredError(new BankingApiError('Wrong OTP', 422, 'OTP_INVALID'))).toBe(
      false,
    );
  });
});
