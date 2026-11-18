import { Inject, Injectable } from '@nestjs/common';
import {
  PAYMENT_STATUS_READ_PORT,
  type PaymentStatusReadPort,
  type PaymentStatusView,
} from '../ports/payment-status.dao.port';

@Injectable()
export class PaymentStatusHandler {
  constructor(@Inject(PAYMENT_STATUS_READ_PORT) private readonly statuses: PaymentStatusReadPort) {}

  execute(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    return this.statuses.find(payerId, paymentId);
  }
}
