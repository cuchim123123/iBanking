import type { VerifyOtpCommand } from '../../commands/verify-otp/verify-otp.command';
import type { Authorization, Failure } from '../../shared/payment.types';
import type { PaymentVerificationRepository } from '../repositories/payment-verification.repository.port';

export type AuthorizationResult = Authorization | Failure;

export const PAYMENT_AUTHORIZATION_UOW_PORT = Symbol('PAYMENT_AUTHORIZATION_UOW_PORT');

export interface PaymentAuthorizationContext {
  readonly payments: PaymentVerificationRepository;
  findReplay(command: VerifyOtpCommand): Promise<AuthorizationResult | null>;
  saveResult(command: VerifyOtpCommand, result: AuthorizationResult): Promise<void>;
  enqueueRevalidation(paymentId: string): Promise<void>;
  now(): Promise<Date>;
}

export interface PaymentAuthorizationUnitOfWork {
  execute<T>(
    payerId: string,
    work: (context: PaymentAuthorizationContext) => Promise<T>,
  ): Promise<T>;
}
