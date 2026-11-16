import type { PaymentTimelineResponse } from '@ibanking/contracts';

export const PAYMENT_TIMELINE_READ_PORT = Symbol('PAYMENT_TIMELINE_READ_PORT');

export interface PaymentTimelineReadPort {
  findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null>;
}
