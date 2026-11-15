import type { PaymentStatusReadPort } from '../ports/dao/payment-status.dao.port';

export class PaymentStatusHandler {
  constructor(private readonly payments: PaymentStatusReadPort) {}

  execute(payerId: string, paymentId: string) {
    return this.payments.find(payerId, paymentId);
  }
}
