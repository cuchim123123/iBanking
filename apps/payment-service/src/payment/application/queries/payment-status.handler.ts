import { Inject, Injectable } from '@nestjs/common';
import {
  PAYMENT_STATUS_READ_PORT,
  type PaymentStatusReadPort,
  type PaymentStatusView,
} from '../ports/payment.ports';

export type { PaymentStatusView };

@Injectable()
export class PaymentStatusHandler {
  constructor(
    @Inject(PAYMENT_STATUS_READ_PORT)
    private readonly statusReadDao: PaymentStatusReadPort,
  ) {}

  async execute(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    return this.statusReadDao.findStatus(payerId, paymentId);
  }
}
