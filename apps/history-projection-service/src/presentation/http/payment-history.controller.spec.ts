import { describe, expect, it, vi } from 'vitest';
import { PaymentHistoryController } from './payment-history.controller';
import { PaymentHistoryHandler } from '../../projection/application/queries/payment-history.handler';
import { PaymentStatusHandler } from '../../projection/application/queries/payment-status.handler';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';

describe('PaymentHistoryController', () => {
  it('delegates list queries to PaymentHistoryHandler', async () => {
    const mockHistoryHandler = {
      execute: vi.fn(async () => ({ items: [], nextCursor: null })),
    };
    const mockStatusHandler = {
      execute: vi.fn(),
    };

    const controller = new PaymentHistoryController(
      mockHistoryHandler as unknown as PaymentHistoryHandler,
      mockStatusHandler as unknown as PaymentStatusHandler,
    );

    const result = await controller.list(
      PAYER_ID,
      20,
      undefined,
      'SV123456',
      'SUCCEEDED',
      'search',
    );
    expect(result).toEqual({ items: [], nextCursor: null });
    expect(mockHistoryHandler.execute).toHaveBeenCalledWith(PAYER_ID, null, 20, {
      mssv: 'SV123456',
      status: 'SUCCEEDED',
      q: 'search',
    });
  });

  it('delegates status query to PaymentStatusHandler and throws 404 when missing', async () => {
    const mockHistoryHandler = { execute: vi.fn() };
    const mockStatusHandler = {
      execute: vi.fn(async () => null),
    };

    const controller = new PaymentHistoryController(
      mockHistoryHandler as unknown as PaymentHistoryHandler,
      mockStatusHandler as unknown as PaymentStatusHandler,
    );

    await expect(controller.status(PAYER_ID, PAYMENT_ID)).rejects.toThrow('Payment not found');
  });

  it('returns payment status when found', async () => {
    const statusData = {
      paymentId: PAYMENT_ID,
      invoiceId: 'inv-1',
      amountVnd: '1000000',
      status: 'SUCCEEDED' as const,
      createdAt: new Date(),
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      otpExpiresAt: new Date(),
    };
    const mockHistoryHandler = { execute: vi.fn() };
    const mockStatusHandler = {
      execute: vi.fn(async () => statusData),
    };

    const controller = new PaymentHistoryController(
      mockHistoryHandler as unknown as PaymentHistoryHandler,
      mockStatusHandler as unknown as PaymentStatusHandler,
    );

    const result = await controller.status(PAYER_ID, PAYMENT_ID);
    expect(result).toBe(statusData);
  });
});
