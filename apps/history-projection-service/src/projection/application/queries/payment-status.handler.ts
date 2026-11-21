import {
  type PaymentStatusReadPort,
  type PaymentStatusView,
} from '../ports/payment-status.dao.port';

export class PaymentStatusHandler {
  constructor(private readonly statuses: PaymentStatusReadPort) {}

  execute(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    return this.statuses.find(payerId, paymentId);
  }
}
