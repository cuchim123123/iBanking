import { describe, expect, it } from 'vitest';
import {
  formatSseCursor,
  parseSseCursor,
  SSE_EVENT_NAMES,
  sseBalanceUpdatedPayloadSchema,
  sseCursorSchema,
  ssePaymentUpdatedPayloadSchema,
  sseReadyPayloadSchema,
} from './sse';

describe('SSE contracts', () => {
  const payerId = '8ac7c32e-5440-4fb9-afd3-e6b6f494186a';
  const paymentId = '33333333-3333-4333-8333-333333333333';
  const invoiceId = '11111111-1111-4111-8111-111111111111';

  it('validates stream.ready, payment.updated, and balance.updated strictly', () => {
    expect(SSE_EVENT_NAMES.READY).toBe('stream.ready');

    expect(
      sseReadyPayloadSchema.parse({
        payerId: payerId.toUpperCase(),
        lastEventId: '42',
        mode: 'kafka',
        connectedAt: '2026-11-16T10:00:00.000Z',
      }),
    ).toEqual({
      payerId,
      lastEventId: '42',
      mode: 'kafka',
      connectedAt: '2026-11-16T10:00:00.000Z',
    });

    expect(
      ssePaymentUpdatedPayloadSchema.parse({
        paymentId,
        invoiceId,
        status: 'SUCCEEDED',
        deliveryStatus: 'ACCEPTED_BY_SMTP',
        amountVnd: '800000',
        payerSeq: '7',
        completedAt: '2026-11-16T10:01:00.000Z',
      }).status,
    ).toBe('SUCCEEDED');

    expect(
      sseBalanceUpdatedPayloadSchema.parse({
        postedBalanceVnd: '1000000',
        availableBalanceVnd: '200000',
        payerSeq: '7',
        updatedAt: '2026-11-16T10:01:00.000Z',
      }).availableBalanceVnd,
    ).toBe('200000');
  });

  it('rejects unknown fields or leaked OTP secrets in SSE payloads', () => {
    const parsed = ssePaymentUpdatedPayloadSchema.safeParse({
      paymentId,
      invoiceId,
      status: 'PENDING_OTP',
      deliveryStatus: 'REQUESTED',
      amountVnd: '800000',
      payerSeq: '1',
      otp: '123456',
    });
    expect(parsed.success).toBe(false);
  });

  it('supports legacy single-stream and composite dual-stream SSE cursors', () => {
    expect(sseCursorSchema.safeParse('42').success).toBe(true);
    expect(sseCursorSchema.safeParse('42:7').success).toBe(true);
    expect(sseCursorSchema.safeParse('0:1').success).toBe(true);
    expect(sseCursorSchema.safeParse('42:abc').success).toBe(false);

    expect(parseSseCursor('42')).toEqual({ paymentSeq: 42n, balanceSeq: null });
    expect(parseSseCursor('42:7')).toEqual({ paymentSeq: 42n, balanceSeq: 7n });
    expect(formatSseCursor(42n, null)).toBe('42');
    expect(formatSseCursor(42n, 7n)).toBe('42:7');

    expect(
      sseBalanceUpdatedPayloadSchema.parse({
        postedBalanceVnd: '1000000',
        reservedVnd: '200000',
        availableBalanceVnd: '800000',
        payerSeq: '7',
        updatedAt: '2026-11-16T10:01:00.000Z',
      }).reservedVnd,
    ).toBe('200000');
  });
});
