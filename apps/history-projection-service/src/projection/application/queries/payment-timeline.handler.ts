import { Inject, Injectable } from '@nestjs/common';
import type { PaymentTimelineResponse } from '@ibanking/contracts';
import {
  PAYMENT_TIMELINE_READ_PORT,
  type PaymentTimelineReadPort,
} from '../ports/payment-timeline.dao.port';

@Injectable()
export class PaymentTimelineHandler {
  constructor(
    @Inject(PAYMENT_TIMELINE_READ_PORT) private readonly timelines: PaymentTimelineReadPort,
  ) {}

  execute(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    return this.timelines.findTimeline(payerId, paymentId);
  }
}
