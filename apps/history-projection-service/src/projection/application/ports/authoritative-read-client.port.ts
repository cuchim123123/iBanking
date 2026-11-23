import type { GetPaymentResponse, GetPaymentTimelineResponse } from '@ibanking/contracts';

export const PAYMENT_CLIENT_PORT = Symbol('PAYMENT_CLIENT_PORT');

export interface PaymentClientPort {
  getPayment(paymentId: string): Promise<GetPaymentResponse>;
  getPaymentTimeline(paymentId: string): Promise<GetPaymentTimelineResponse>;
}
