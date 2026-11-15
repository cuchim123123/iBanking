import { describe, expect, it } from 'vitest';
import { decodeHistoryCursor } from '../../presentation/http/dto/payment.dto';
import { PaymentHistoryHandler } from './payment-history.handler';

describe('PaymentHistoryHandler', () => {
  it('slices limit rows and encodes a base64url cursor when more entries exist', async () => {
    const requestedLimits: number[] = [];
    const handler = new PaymentHistoryHandler({
      list: async (_payerId, _cursor, limit) => {
        requestedLimits.push(limit);
        return [
          {
            paymentId: '11111111-1111-4111-8111-111111111111',
            invoiceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            studentId: 'STU001',
            amountVnd: '1000000',
            status: 'SUCCEEDED',
            postedAt: '2026-11-15T10:02:00.123456Z',
          },
          {
            paymentId: '22222222-2222-4222-8222-222222222222',
            invoiceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            studentId: 'STU001',
            amountVnd: '2000000',
            status: 'SUCCEEDED',
            postedAt: '2026-11-15T10:01:00.654321Z',
          },
          {
            paymentId: '33333333-3333-4333-8333-333333333333',
            invoiceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            studentId: 'STU001',
            amountVnd: '3000000',
            status: 'FAILED',
            postedAt: '2026-11-15T10:00:00.000001Z',
          },
        ];
      },
    });

    const page = await handler.execute('payer-1', null, 2);

    expect(requestedLimits).toEqual([3]);
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    expect(decodeHistoryCursor(page.nextCursor ?? undefined)).toEqual({
      postedAt: '2026-11-15T10:01:00.654321Z',
      paymentId: '22222222-2222-4222-8222-222222222222',
    });
  });

  it('returns null nextCursor when results fit within limit', async () => {
    const handler = new PaymentHistoryHandler({
      list: async () => [],
    });

    await expect(handler.execute('payer-1', null, 20)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });
});
