import { Inject, Injectable } from '@nestjs/common';
import { ClaimOtpDeliveryResult, type EmailRequestEvent } from '@ibanking/contracts';
import { type DeliveryStatus, EmailDelivery } from '../../../domain/entities/email-delivery.entity';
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
    const { paymentId, payerId, recipientEmail } = event.payload;
    const dedupeKey = `OTP_EMAIL:${paymentId.toLowerCase()}`;

    // Phase 1 (Short TX 1): Check terminal state and claim IN_PROGRESS without holding PG locks during I/O
    const claimResult = await this.uow.executeInTransaction(async ({ deliveries }) => {
      let delivery = await deliveries.findByDedupeKey(dedupeKey);
      if (delivery && delivery.isTerminal()) {
        return { kind: 'already_handled' as const };
      }

      if (!delivery) {
        delivery = EmailDelivery.create('OTP_EMAIL', paymentId, recipientEmail);
      } else {
        delivery.incrementAttempt();
      }
      delivery.markInProgress();
      await deliveries.save(delivery);
      return { kind: 'claimed' as const, delivery };
    });

    if (claimResult.kind === 'already_handled') {
      return { outcome: 'ALREADY_HANDLED' };
    }

    const { delivery } = claimResult;

    // Phase 2 (Unlocked External I/O): gRPC ClaimOtpDelivery + SMTP send outside any DB transaction
    let claim;
    try {
      claim = await this.verificationClient.claimOtpDelivery(paymentId);
    } catch (err) {
      const reason = `VERIFICATION_GRPC_ERROR: ${(err as Error).message}`;
      return this.persistFailureAndEvent({
        delivery,
        payerId,
        attempt,
        maxAttempts,
        reason,
      });
    }

    if (
      claim.result === ClaimOtpDeliveryResult.EXPIRED ||
      claim.result === ClaimOtpDeliveryResult.ALREADY_CONSUMED
    ) {
      await this.uow.executeInTransaction(async ({ deliveries }) => {
        delivery.recordSkipped('INACTIVE_OR_EXPIRED');
        await deliveries.save(delivery);
      });
      return { outcome: 'SKIPPED', reason: 'INACTIVE_OR_EXPIRED' };
    }

    if (claim.result === ClaimOtpDeliveryResult.NOT_FOUND) {
      return this.persistFailureAndEvent({
        delivery,
        payerId,
        attempt,
        maxAttempts,
        reason: 'CHALLENGE_NOT_FOUND',
      });
    }

    if (!claim.otp_code || !/^\d{6}$/.test(claim.otp_code)) {
      return this.persistFailureAndEvent({
        delivery,
        payerId,
        attempt,
        maxAttempts,
        reason: 'INVALID_OTP_PAYLOAD',
      });
    }

    let sendStatus: DeliveryStatus;
    try {
      sendStatus = await this.mailSender.sendOtp(
        claim.recipient_email || recipientEmail,
        claim.otp_code,
      );
    } catch (err) {
      return this.persistFailureAndEvent({
        delivery,
        payerId,
        attempt,
        maxAttempts,
        reason: `OTP SMTP error: ${(err as Error).message}`,
      });
    }

    // Phase 3 (Short TX 2): Persist final status and append banking.email.delivery-recorded.v1 to outbox
    if (sendStatus === 'ACCEPTED_BY_SMTP') {
      await this.uow.executeInTransaction(async ({ deliveries, outbox }) => {
        delivery.recordSuccess();
        await deliveries.save(delivery);
        await outbox?.publishDeliveryRecorded({
          kind: 'OTP_EMAIL',
          paymentId,
          payerId,
          deliveryVersion: delivery.attempts,
          status: 'ACCEPTED_BY_SMTP',
        });
      });
      return { outcome: 'SENT' };
    }

    return this.persistFailureAndEvent({
      delivery,
      payerId,
      attempt,
      maxAttempts,
      reason: `OTP SMTP delivery returned ${sendStatus}`,
      recordedStatus: sendStatus === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
    });
  }

  private async processReceiptEmail(
    event: Extract<EmailRequestEvent, { eventType: 'banking.email.receipt-requested.v1' }>,
    attempt: number,
    maxAttempts: number,
  ): Promise<ProcessEmailJobOutcome> {
    const { paymentId, payerId, recipientEmail, amountVnd } = event.payload;
    const dedupeKey = `RECEIPT_EMAIL:${paymentId.toLowerCase()}`;

    // Phase 1 (Short TX 1)
    const claimResult = await this.uow.executeInTransaction(async ({ deliveries }) => {
      let delivery = await deliveries.findByDedupeKey(dedupeKey);
      if (delivery && delivery.isTerminal()) {
        return { kind: 'already_handled' as const };
      }

      if (!delivery) {
        delivery = EmailDelivery.create('RECEIPT_EMAIL', paymentId, recipientEmail);
      } else {
        delivery.incrementAttempt();
      }
      delivery.markInProgress();
      await deliveries.save(delivery);
      return { kind: 'claimed' as const, delivery };
    });

    if (claimResult.kind === 'already_handled') {
      return { outcome: 'ALREADY_HANDLED' };
    }

    const { delivery } = claimResult;

    // Phase 2 (Unlocked External I/O)
    let sendStatus: DeliveryStatus;
    try {
      sendStatus = await this.mailSender.sendReceipt(recipientEmail, paymentId, amountVnd);
    } catch (err) {
      return this.persistFailureAndEvent({
        delivery,
        payerId,
        attempt,
        maxAttempts,
        reason: `Receipt SMTP error: ${(err as Error).message}`,
      });
    }

    // Phase 3 (Short TX 2)
    if (sendStatus === 'ACCEPTED_BY_SMTP') {
      await this.uow.executeInTransaction(async ({ deliveries, outbox }) => {
        delivery.recordSuccess();
        await deliveries.save(delivery);
        await outbox?.publishDeliveryRecorded({
          kind: 'RECEIPT_EMAIL',
          paymentId,
          payerId,
          deliveryVersion: delivery.attempts,
          status: 'ACCEPTED_BY_SMTP',
        });
      });
      return { outcome: 'SENT' };
    }

    return this.persistFailureAndEvent({
      delivery,
      payerId,
      attempt,
      maxAttempts,
      reason: `Receipt SMTP delivery returned ${sendStatus}`,
      recordedStatus: sendStatus === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
    });
  }

  private async persistFailureAndEvent(input: {
    delivery: EmailDelivery;
    payerId: string;
    attempt: number;
    maxAttempts: number;
    reason: string;
    recordedStatus?: 'FAILED' | 'UNKNOWN';
  }): Promise<ProcessEmailJobOutcome> {
    const isExhausted = input.attempt >= input.maxAttempts;
    await this.uow.executeInTransaction(async ({ deliveries, outbox }) => {
      input.delivery.recordFailure(input.reason, isExhausted);
      await deliveries.save(input.delivery);
      await outbox?.publishDeliveryRecorded({
        kind: input.delivery.kind,
        paymentId: input.delivery.paymentId,
        payerId: input.payerId,
        deliveryVersion: input.delivery.attempts,
        status: input.recordedStatus ?? 'FAILED',
        errorReason: input.reason,
      });
    });

    if (isExhausted) {
      return { outcome: 'DLQ', reason: input.reason };
    }
    return {
      outcome: 'RETRY',
      delayTier: input.attempt === 1 ? '15s' : '60s',
      reason: input.reason,
    };
  }
}
