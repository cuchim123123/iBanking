import { describe, expect, it, vi } from 'vitest';
import type { PaymentTimelineResponse } from '@ibanking/contracts';
import type { PaymentTimelineHandler } from '../../application/queries/payment-timeline.handler';
import { PaymentTimelineController } from './payment-timeline.controller';

describe('PaymentTimelineController', () => {
  it('returns validated payment timeline response', async () => {
    const payload: PaymentTimelineResponse = {
      paymentId: '11111111-1111-4111-8111-111111111111',
      invoiceId: '22222222-2222-4222-8222-222222222222',
      amountVnd: '800000',
      status: 'SUCCEEDED',
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      receiptStatus: 'ACCEPTED_BY_SMTP',
      steps: [
        {
          stepType: 'PAYMENT_INITIATED',
          title: 'Payment initiated',
          detail: 'OTP challenge issued for 800000 VND',
          occurredAt: '2026-11-16T01:00:00.000001Z',
        },
      ],
    };

    const controller = new PaymentTimelineController({
      execute: vi.fn().mockResolvedValue(payload),
    } as unknown as PaymentTimelineHandler);

    await expect(
      controller.timeline(
        '33333333-3333-4333-8333-333333333333',
        '11111111-1111-4111-8111-111111111111',
      ),
    ).resolves.toEqual(payload);
  });

  it('throws 404 PAYMENT_NOT_FOUND when payment does not exist for payer', async () => {
    const controller = new PaymentTimelineController({
      execute: vi.fn().mockResolvedValue(null),
    } as unknown as PaymentTimelineHandler);

    await expect(
      controller.timeline(
        '33333333-3333-4333-8333-333333333333',
        '11111111-1111-4111-8111-111111111111',
      ),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'PAYMENT_NOT_FOUND' },
    });
  });
});
