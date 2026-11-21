import { type PaymentStatusReadPort, type PaymentStatusView } from '../ports/payment.ports';

export type { PaymentStatusView };

export class PaymentStatusHandler {
  constructor(private readonly statusReadDao: PaymentStatusReadPort) {}

  async execute(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    return this.statusReadDao.findStatus(payerId, paymentId);
  }
}
