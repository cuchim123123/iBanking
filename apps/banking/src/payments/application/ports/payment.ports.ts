import type { InitiatePaymentCommand } from '../commands/initiate-payment/initiate-payment.command';

export const PAYMENT_INITIATION_PORT = Symbol('PAYMENT_INITIATION_PORT');
export const OTP_MAIL_PORT = Symbol('OTP_MAIL_PORT');

export type PaymentError =
  | 'INVALID_TERMS_VERSION'
  | 'INVOICE_NOT_FOUND'
  | 'WALLET_NOT_FOUND'
  | 'INVOICE_ALREADY_PAID'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'INSUFFICIENT_FUNDS'
  | 'RATE_LIMITED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'PAYMENT_NOT_FOUND'
  | 'PAYMENT_ALREADY_FINALIZED'
  | 'OTP_INVALID'
  | 'OTP_EXPIRED'
  | 'OTP_ATTEMPTS_EXCEEDED';
export type Failure = { error: PaymentError };
export type Pending = {
  paymentId: string;
  status: 'PENDING_OTP';
  amountVnd: string;
  otpExpiresAt: string;
  deliveryStatus: 'REQUESTED';
};
export type Authorization = { paymentId: string; status: 'PROCESSING' };
export type DeliveryStatus = 'REQUESTED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';
export interface PaymentInitiationPort {
  findInitiation(input: InitiatePaymentCommand['data']): Promise<Pending | Failure | null>;
  issue(
    input: InitiatePaymentCommand['data'],
    obligation: { amountVnd: string; version: string },
  ): Promise<Failure | { pending: Pending; mail?: { recipient: string; otp: string } }>;
  recordDelivery(paymentId: string, status: DeliveryStatus): Promise<void>;
}

export interface OtpMailPort {
  send(recipient: string, otp: string): Promise<DeliveryStatus>;
}
