import type { Payment } from '../../../domain/payment';
import type { InitiatePaymentCommand } from '../../commands/initiate-payment/initiate-payment.command';
import type { DeliveryStatus, Failure, Pending } from '../../shared/payment.types';

export const PAYMENT_INITIATION_UOW_PORT = Symbol('PAYMENT_INITIATION_UOW_PORT');

export interface PayerInitiationState {
  accountId: string;
  recipientEmail: string;
  availableVnd: string;
  recentIssuanceCount: number;
}

export interface PaymentInitiationContext {
  findReplay(): Promise<Pending | Failure | null>;
  loadPayerState(): Promise<PayerInitiationState | null>;
  persistInitiation(
    payment: Payment,
    termsVersion: string,
    recipientEmail: string,
    accountId: string,
  ): Promise<{ pending: Pending; mail: { recipient: string; otp: string } }>;
}

export interface PaymentInitiationUnitOfWork {
  findInitiation(input: InitiatePaymentCommand['data']): Promise<Pending | Failure | null>;
  initiateTransaction<T>(
    input: InitiatePaymentCommand['data'],
    work: (context: PaymentInitiationContext) => Promise<T>,
  ): Promise<T>;
  recordDelivery(paymentId: string, status: DeliveryStatus): Promise<void>;
}
