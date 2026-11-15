import { describe, expect, it } from 'vitest';
import {
  decodeHistoryCursor,
  historyLimitQuerySchema,
  idempotencyKeySchema,
  initiatePaymentSchema,
  paymentIdParamSchema,
} from './payment.dto';

describe('PaymentHistory cursor datetime compatibility', () => {
  it('returns null when cursor is undefined', () => {
    expect(decodeHistoryCursor(undefined)).toBeNull();
  });

  it('accepts PostgreSQL microsecond UTC cursor timestamps produced by to_char', () => {
    const encoded = Buffer.from(
      JSON.stringify({
        postedAt: '2026-11-15T08:15:30.123456Z',
        paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
      }),
    ).toString('base64url');

    expect(decodeHistoryCursor(encoded)).toEqual({
      postedAt: '2026-11-15T08:15:30.123456Z',
      paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
    });
  });

  it('rejects malformed cursor timestamps and non-UUID payment identifiers', () => {
    const badTimestamp = Buffer.from(
      JSON.stringify({
        postedAt: 'not-a-timestamp',
        paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
      }),
    ).toString('base64url');

    const badPaymentId = Buffer.from(
      JSON.stringify({
        postedAt: '2026-11-15T08:15:30.123456Z',
        paymentId: 'not-a-uuid',
      }),
    ).toString('base64url');

    expect(() => decodeHistoryCursor(badTimestamp)).toThrowError('Invalid history cursor');
    expect(() => decodeHistoryCursor(badPaymentId)).toThrowError('Invalid history cursor');
  });

  it('normalizes payment initiation UUIDs and student IDs while rejecting whitespace or blank keys', () => {
    expect(
      initiatePaymentSchema.parse({
        invoiceId: 'F81D4FAE-7DEC-11D0-A765-00A0C91E6BF6',
        studentId: ' demo001 ',
        acceptedTermsVersion: ' v1 ',
      }),
    ).toEqual({
      invoiceId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      studentId: 'DEMO001',
      acceptedTermsVersion: 'v1',
    });

    expect(
      initiatePaymentSchema.safeParse({
        invoiceId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
        studentId: 'DEMO 001',
        acceptedTermsVersion: 'v1',
      }).success,
    ).toBe(false);

    expect(paymentIdParamSchema.parse('A11D4FAE-7DEC-11D0-A765-00A0C91E6BF1')).toBe(
      'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
    );
    expect(idempotencyKeySchema.safeParse('   ').success).toBe(false);

    expect(historyLimitQuerySchema.parse(undefined)).toBe(20);
    expect(historyLimitQuerySchema.parse('50')).toBe(50);
    expect(historyLimitQuerySchema.safeParse('0').success).toBe(false);
    expect(historyLimitQuerySchema.safeParse('101').success).toBe(false);
    expect(historyLimitQuerySchema.safeParse('true').success).toBe(false);
  });
});
