import type { GetPaymentResponse } from '@ibanking/contracts/grpc';

export const PAYMENT_CLIENT_PORT = Symbol('PAYMENT_CLIENT_PORT');

export interface PaymentClientPort {
  getPayment(paymentId: string): Promise<GetPaymentResponse | null>;
}
