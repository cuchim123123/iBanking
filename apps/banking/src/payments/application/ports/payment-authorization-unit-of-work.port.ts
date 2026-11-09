import type { Payment } from '../../domain/payment';
import type { VerifyOtpCommand } from '../commands/verify-otp/verify-otp.command';
import type { Authorization, Failure } from './payment.ports';

export type AuthorizationResult = Authorization | Failure;

export const PAYMENT_VERIFICATION_REPOSITORY_PORT = Symbol('PAYMENT_VERIFICATION_REPOSITORY_PORT');
export const PAYMENT_AUTHORIZATION_UOW_PORT = Symbol('PAYMENT_AUTHORIZATION_UOW_PORT');

export interface PaymentVerificationRepository {
  load(command: VerifyOtpCommand): Promise<{ payment: Payment; matches: boolean } | null>;
  save(payment: Payment): Promise<void>;
}

export interface PaymentAuthorizationContext {
  payments: PaymentVerificationRepository;
  findReplay(command: VerifyOtpCommand): Promise<AuthorizationResult | null>;
  saveResult(command: VerifyOtpCommand, result: AuthorizationResult): Promise<void>;
  now(): Promise<Date>;
  enqueueRevalidation(paymentId: string): Promise<void>;
}

export interface PaymentAuthorizationUnitOfWork {
  execute<T>(
    payerId: string,
    work: (context: PaymentAuthorizationContext) => Promise<T>,
  ): Promise<T>;
}
