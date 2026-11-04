import type { PaymentStatusReadPort } from '../ports/payment-status-read.port';

export class PaymentStatusHandler {
  constructor(private readonly payments: PaymentStatusReadPort) {}

  execute(payerId: string, paymentId: string) {
    return this.payments.find(payerId, paymentId);
  }
}
