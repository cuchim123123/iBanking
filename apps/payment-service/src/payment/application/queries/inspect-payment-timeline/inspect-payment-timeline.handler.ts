import type { PaymentInquiryPort } from '../../ports/payment-inquiry.port';
import type { InspectPaymentTimelineQuery } from './inspect-payment-timeline.query';

export class InspectPaymentTimelineHandler {
  constructor(private readonly payments: Pick<PaymentInquiryPort, 'findTimeline'>) {}

  execute({ paymentId, payerId }: InspectPaymentTimelineQuery) {
    return this.payments.findTimeline(paymentId, payerId);
  }
}
