import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const historyCursorPositionSchema = z.strictObject({
  postedAt: z.iso.datetime(),
  paymentId: z.uuid(),
});

describe('PaymentHistory cursor datetime compatibility', () => {
  it('accepts PostgreSQL microsecond UTC cursor timestamps produced by to_char', () => {
    const encoded = Buffer.from(
      JSON.stringify({
        postedAt: '2026-11-15T08:15:30.123456Z',
        paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
      }),
    ).toString('base64url');

    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString());
    expect(historyCursorPositionSchema.safeParse(decoded).success).toBe(true);
  });

  it('rejects malformed cursor timestamps and non-UUID payment identifiers', () => {
    expect(
      historyCursorPositionSchema.safeParse({
        postedAt: 'not-a-timestamp',
        paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
      }).success,
    ).toBe(false);

    expect(
      historyCursorPositionSchema.safeParse({
        postedAt: '2026-11-15T08:15:30.123456Z',
        paymentId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });
});
