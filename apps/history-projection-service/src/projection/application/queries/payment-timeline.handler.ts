import type { PaymentTimelineReadPort } from '../ports/payment-timeline.dao.port';

export class PaymentTimelineHandler {
  constructor(private readonly timelines: PaymentTimelineReadPort) {}

  execute(payerId: string, paymentId: string) {
    return this.timelines.findTimeline(payerId, paymentId);
  }
}
