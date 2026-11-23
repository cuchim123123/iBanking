export const MAIL_SENDER_PORT = Symbol('MAIL_SENDER_PORT');

export type MailSendOutcome = 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';

export interface MailSenderPort {
  sendOtp(recipientEmail: string, code: string): Promise<MailSendOutcome>;

  sendReceipt(
    recipientEmail: string,
    paymentId: string,
    amountVnd: string,
  ): Promise<MailSendOutcome>;
}
