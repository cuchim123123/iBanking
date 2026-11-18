import type {
  GetPaymentResponse,
  GetPaymentTimelineResponse,
  GetWalletResponse,
} from '@ibanking/contracts';

export const PAYMENT_CLIENT_PORT = Symbol('PAYMENT_CLIENT_PORT');
export const ACCOUNT_CLIENT_PORT = Symbol('ACCOUNT_CLIENT_PORT');

export interface PaymentClientPort {
  getPayment(paymentId: string): Promise<GetPaymentResponse>;
  getPaymentTimeline(paymentId: string): Promise<GetPaymentTimelineResponse>;
}

export interface AccountClientPort {
  getWallet(payerId: string): Promise<GetWalletResponse>;
}
