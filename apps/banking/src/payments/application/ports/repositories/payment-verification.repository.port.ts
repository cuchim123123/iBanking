import type { Payment } from '../../../domain/payment';
import type { VerifyOtpCommand } from '../../commands/verify-otp/verify-otp.command';

export const PAYMENT_VERIFICATION_REPOSITORY_PORT = Symbol('PAYMENT_VERIFICATION_REPOSITORY_PORT');

export interface PaymentVerificationRepository {
  load(command: VerifyOtpCommand): Promise<{ payment: Payment; matches: boolean } | null>;
  save(payment: Payment): Promise<void>;
}
