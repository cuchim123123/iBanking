import type { DeliveryStatus } from '../../domain/entities/email-delivery.entity';

export const MAIL_SENDER_PORT = Symbol('MAIL_SENDER_PORT');

export interface MailSenderPort {
  sendOtp(recipientEmail: string, code: string): Promise<'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN'>;

  sendReceipt(
    recipientEmail: string,
    paymentId: string,
    amountVnd: string,
  ): Promise<DeliveryStatus>;
}
