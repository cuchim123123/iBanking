import { describe, expect, it } from 'vitest';
import type { PaymentTimelineResponse } from '@ibanking/contracts';
import { PaymentTimelineHandler } from './payment-timeline.handler';

describe('PaymentTimelineHandler', () => {
  it('returns the payment timeline from the read port when present', async () => {
    const expected: PaymentTimelineResponse = {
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
          occurredAt: '2026-11-16T00:30:00.000001Z',
        },
      ],
    };

    const handler = new PaymentTimelineHandler({
      findTimeline: async () => expected,
    });

    await expect(
      handler.execute(
        '33333333-3333-4333-8333-333333333333',
        '11111111-1111-4111-8111-111111111111',
      ),
    ).resolves.toEqual(expected);
  });

  it('returns null when no payment belongs to the payer', async () => {
    const handler = new PaymentTimelineHandler({
      findTimeline: async () => null,
    });

    await expect(
      handler.execute(
        '33333333-3333-4333-8333-333333333333',
        '11111111-1111-4111-8111-111111111111',
      ),
    ).resolves.toBeNull();
  });
});
