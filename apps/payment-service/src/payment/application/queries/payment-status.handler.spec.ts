import { describe, expect, it, vi } from 'vitest';
import type { PaymentStatusReadPort } from '../ports/payment.ports';
import { PaymentStatusHandler } from './payment-status.handler';

describe('PaymentStatusHandler', () => {
  it('delegates to the PaymentStatusReadPort and returns view', async () => {
    const mockDao: PaymentStatusReadPort = {
      findStatus: vi.fn(async (_payerId, paymentId) => ({
        paymentId,
        invoiceId: 'ob-1',
        amountVnd: '500000',
        status: 'SUCCEEDED',
        createdAt: '2026-11-19T00:00:00.000000Z',
        completedAt: '2026-11-19T00:00:05.000000Z',
        failureCode: null,
      })),
    };

    const handler = new PaymentStatusHandler(mockDao);
    const result = await handler.execute('payer-1', 'pay-1');

    expect(mockDao.findStatus).toHaveBeenCalledWith('payer-1', 'pay-1');
    expect(result).toEqual({
      paymentId: 'pay-1',
      invoiceId: 'ob-1',
      amountVnd: '500000',
      status: 'SUCCEEDED',
      createdAt: '2026-11-19T00:00:00.000000Z',
      completedAt: '2026-11-19T00:00:05.000000Z',
      failureCode: null,
    });
  });

  it('returns null when payment is not found for payer', async () => {
    const mockDao: PaymentStatusReadPort = {
      findStatus: vi.fn(async () => null),
    };

    const handler = new PaymentStatusHandler(mockDao);
    const result = await handler.execute('payer-1', 'pay-unknown');

    expect(result).toBeNull();
  });
});
