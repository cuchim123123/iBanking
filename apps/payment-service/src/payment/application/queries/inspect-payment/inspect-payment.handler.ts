import type { PaymentInquiryPort } from '../../ports/payment-inquiry.port';
import type { InspectPaymentQuery } from './inspect-payment.query';

export class InspectPaymentHandler {
  constructor(private readonly payments: Pick<PaymentInquiryPort, 'findPayment'>) {}

  execute({ paymentId, payerId }: InspectPaymentQuery) {
    return this.payments.findPayment(paymentId, payerId);
  }
}
