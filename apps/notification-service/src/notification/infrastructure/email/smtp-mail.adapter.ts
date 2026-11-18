import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import type { DeliveryStatus } from '../../domain/entities/email-delivery.entity';
import type { MailSenderPort } from '../../application/ports/mail-sender.port';

export interface SmtpMailOptions {
  host: string;
  port: number;
  timeoutMs: number;
  from: string;
  user?: string;
  pass?: string;
}

@Injectable()
export class SmtpMailAdapter implements MailSenderPort, OnApplicationShutdown {
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(options: SmtpMailOptions) {
    this.from = options.from;
    this.transport = createTransport({
      host: options.host,
      port: options.port,
      connectionTimeout: options.timeoutMs,
      greetingTimeout: options.timeoutMs,
      socketTimeout: options.timeoutMs,
      ...(options.user && options.pass
        ? {
            auth: {
              user: options.user,
              pass: options.pass,
            },
          }
        : {}),
    });
  }

  async sendOtp(
    recipient: string,
    otp: string,
  ): Promise<'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN'> {
    try {
      const result = await this.transport.sendMail({
        from: this.from,
        to: recipient,
        subject: 'iBanking tuition payment verification',
        text: `Your iBanking tuition payment verification code is ${otp}. Use it before the expiry shown in the app.`,
      });
      return result.accepted.length > 0 ? 'ACCEPTED_BY_SMTP' : 'FAILED';
    } catch {
      return 'UNKNOWN';
    }
  }

  async sendReceipt(
    recipient: string,
    paymentId: string,
    amountVnd: string,
  ): Promise<DeliveryStatus> {
    try {
      const response = await this.transport.sendMail({
        from: this.from,
        to: recipient,
        subject: 'iBanking tuition payment receipt',
        text: `Payment ${paymentId} succeeded. Amount: ${amountVnd} VND.`,
      });
      return response.accepted.length > 0 ? 'ACCEPTED_BY_SMTP' : 'FAILED';
    } catch {
      return 'UNKNOWN';
    }
  }

  onApplicationShutdown(): void {
    this.transport.close();
  }
}
