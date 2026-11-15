import { describe, expect, it } from 'vitest';
import { decodeHistoryCursor } from './payment.dto';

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
});
