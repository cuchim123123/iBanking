import type { DeliveryStatus } from '../../shared/payment.types';

export const OTP_MAIL_PORT = Symbol('OTP_MAIL_PORT');

export interface OtpMailPort {
  send(recipient: string, otp: string): Promise<DeliveryStatus>;
}
