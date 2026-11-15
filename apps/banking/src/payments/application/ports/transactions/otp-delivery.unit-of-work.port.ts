import type { DeliveryStatus } from '../../shared/payment.types';

export const OTP_DELIVERY_UOW_PORT = Symbol('OTP_DELIVERY_UOW_PORT');

export type OtpDeliveryTarget =
  | { kind: 'skip'; reason: 'INACTIVE_OR_EXPIRED' }
  | { kind: 'ready'; recipientEmail: string; otp: string };

export interface OtpDeliveryUnitOfWork {
  claimDeliveryTarget(paymentId: string): Promise<OtpDeliveryTarget>;
  recordDeliveryOutcome(paymentId: string, status: DeliveryStatus): Promise<void>;
}
