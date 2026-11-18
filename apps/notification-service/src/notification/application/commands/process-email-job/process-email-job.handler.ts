import { Inject, Injectable } from '@nestjs/common';
import { ClaimOtpDeliveryResult, type EmailRequestEvent } from '@ibanking/contracts';
import { EmailDelivery } from '../../../domain/entities/email-delivery.entity';
import { MAIL_SENDER_PORT, type MailSenderPort } from '../../ports/mail-sender.port';
import {
  NOTIFICATION_UOW_PORT,
  type NotificationUnitOfWorkPort,
} from '../../ports/notification-unit-of-work.port';
import {
  VERIFICATION_CLIENT_PORT,
  type VerificationClientPort,
} from '../../ports/verification-client.port';

export interface ProcessEmailJobInput {
  readonly event: EmailRequestEvent;
  readonly attempt: number;
  readonly maxAttempts: number;
}

export type ProcessEmailJobOutcome =
  | { readonly outcome: 'SENT' }
  | { readonly outcome: 'ALREADY_HANDLED' }
  | { readonly outcome: 'SKIPPED'; readonly reason: string }
  | { readonly outcome: 'RETRY'; readonly delayTier: '15s' | '60s'; readonly reason: string }
  | { readonly outcome: 'DLQ'; readonly reason: string };

@Injectable()
export class ProcessEmailJobHandler {
  constructor(
    @Inject(NOTIFICATION_UOW_PORT)
    private readonly uow: NotificationUnitOfWorkPort,
    @Inject(MAIL_SENDER_PORT)
    private readonly mailSender: MailSenderPort,
    @Inject(VERIFICATION_CLIENT_PORT)
    private readonly verificationClient: VerificationClientPort,
  ) {}

  async execute(input: ProcessEmailJobInput): Promise<ProcessEmailJobOutcome> {
    if (input.event.eventType === 'banking.email.otp-requested.v1') {
      return this.processOtpEmail(input.event, input.attempt, input.maxAttempts);
    }
    return this.processReceiptEmail(input.event, input.attempt, input.maxAttempts);
  }

  private async processOtpEmail(
    event: Extract<EmailRequestEvent, { eventType: 'banking.email.otp-requested.v1' }>,
    attempt: number,
    maxAttempts: number,
  ): Promise<ProcessEmailJobOutcome> {
    const { paymentId, recipientEmail } = event.payload;
    const dedupeKey = `OTP_EMAIL:${paymentId.toLowerCase()}`;

    return this.uow.executeInTransaction(async ({ deliveries }) => {
      let delivery = await deliveries.findByDedupeKey(dedupeKey);
      if (delivery && delivery.isTerminal()) {
        return { outcome: 'ALREADY_HANDLED' };
      }

      if (!delivery) {
        delivery = EmailDelivery.create('OTP_EMAIL', paymentId, recipientEmail);
      }

      const claim = await this.verificationClient.claimOtpDelivery(paymentId);

      if (
        claim.result === ClaimOtpDeliveryResult.EXPIRED ||
        claim.result === ClaimOtpDeliveryResult.ALREADY_CONSUMED
      ) {
        delivery.recordSkipped('INACTIVE_OR_EXPIRED');
        await deliveries.save(delivery);
        return { outcome: 'SKIPPED', reason: 'INACTIVE_OR_EXPIRED' };
      }

      if (claim.result === ClaimOtpDeliveryResult.NOT_FOUND) {
        const reason = 'CHALLENGE_NOT_FOUND';
        const isExhausted = attempt >= maxAttempts;
        delivery.recordFailure(reason, isExhausted);
        await deliveries.save(delivery);

        if (isExhausted) {
          return { outcome: 'DLQ', reason };
        }
        return {
          outcome: 'RETRY',
          delayTier: attempt === 1 ? '15s' : '60s',
          reason,
        };
      }

      const sendStatus = await this.mailSender.sendOtp(
        claim.recipient_email || recipientEmail,
        claim.otp_code,
      );

      if (sendStatus === 'ACCEPTED_BY_SMTP') {
        delivery.recordSuccess();
        await deliveries.save(delivery);
        return { outcome: 'SENT' };
      }

      const reason = `OTP SMTP delivery returned ${sendStatus}`;
      const isExhausted = attempt >= maxAttempts;
      delivery.recordFailure(reason, isExhausted);
      await deliveries.save(delivery);

      if (isExhausted) {
        return { outcome: 'DLQ', reason };
      }
      return {
        outcome: 'RETRY',
        delayTier: attempt === 1 ? '15s' : '60s',
        reason,
      };
    });
  }

  private async processReceiptEmail(
    event: Extract<EmailRequestEvent, { eventType: 'banking.email.receipt-requested.v1' }>,
    attempt: number,
    maxAttempts: number,
  ): Promise<ProcessEmailJobOutcome> {
    const { paymentId, recipientEmail, amountVnd } = event.payload;
    const dedupeKey = `RECEIPT_EMAIL:${paymentId.toLowerCase()}`;

    return this.uow.executeInTransaction(async ({ deliveries }) => {
      let delivery = await deliveries.findByDedupeKey(dedupeKey);
      if (delivery && delivery.isTerminal()) {
        return { outcome: 'ALREADY_HANDLED' };
      }

      if (!delivery) {
        delivery = EmailDelivery.create('RECEIPT_EMAIL', paymentId, recipientEmail);
      }

      const sendStatus = await this.mailSender.sendReceipt(recipientEmail, paymentId, amountVnd);

      if (sendStatus === 'ACCEPTED_BY_SMTP') {
        delivery.recordSuccess();
        await deliveries.save(delivery);
        return { outcome: 'SENT' };
      }

      const reason = `Receipt SMTP delivery returned ${sendStatus}`;
      const isExhausted = attempt >= maxAttempts;
      delivery.recordFailure(reason, isExhausted);
      await deliveries.save(delivery);

      if (isExhausted) {
        return { outcome: 'DLQ', reason };
      }
      return {
        outcome: 'RETRY',
        delayTier: attempt === 1 ? '15s' : '60s',
        reason,
      };
    });
  }
}
