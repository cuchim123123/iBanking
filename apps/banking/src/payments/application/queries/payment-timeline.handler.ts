import type { PaymentTimelineResponse } from '@ibanking/contracts';
import type { PaymentTimelineReadPort } from '../ports/dao/payment-timeline.dao.port';

export class PaymentTimelineHandler {
  constructor(private readonly timelines: PaymentTimelineReadPort) {}

  execute(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    return this.timelines.findTimeline(payerId, paymentId);
  }
}
