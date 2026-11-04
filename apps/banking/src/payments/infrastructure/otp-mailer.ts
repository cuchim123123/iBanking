import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../packages/runtime/config';
import type { DeliveryStatus, OtpMailPort } from '../application/ports/payment.ports';

@Injectable()
export class OtpMailer implements OtpMailPort, OnApplicationShutdown {
  private readonly transport;

  constructor(@Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {
    this.transport = createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      connectionTimeout: config.SMTP_TIMEOUT_MS,
      greetingTimeout: config.SMTP_TIMEOUT_MS,
      socketTimeout: config.SMTP_TIMEOUT_MS,
    });
  }

  async send(recipient: string, otp: string): Promise<DeliveryStatus> {
    try {
      const result = await this.transport.sendMail({
        from: this.config.SMTP_FROM,
        to: recipient,
        subject: 'iBanking tuition payment verification',
        text: `Your iBanking tuition payment verification code is ${otp}. Use it before the expiry shown in the app.`,
      });
      return result.accepted.length > 0 ? 'ACCEPTED_BY_SMTP' : 'FAILED';
    } catch {
      return 'UNKNOWN';
    }
  }

  async sendReceipt(recipient: string, paymentId: string, amountVnd: string): Promise<void> {
    const response = await this.transport.sendMail({
      from: this.config.SMTP_FROM, to: recipient, subject: 'iBanking tuition payment receipt',
      text: `Payment ${paymentId} succeeded. Amount: ${amountVnd} VND.`,
    });
    if (!response.accepted.length) throw new Error('Receipt not accepted by SMTP');
  }

  onApplicationShutdown(): void {
    this.transport.close();
  }
}
