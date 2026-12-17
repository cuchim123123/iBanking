import {
  EmailDelivery,
  type EmailSendResult,
} from '../../../domain/entities/email-delivery.entity';
import type { MailSenderPort, MailSendOutcome } from '../../ports/mail-sender.port';
import type { NotificationUnitOfWorkPort } from '../../ports/notification-unit-of-work.port';
import type { VerificationClientPort } from '../../ports/verification-client.port';
import type {
  EmailJobEvent,
  ProcessEmailJobInput,
  ProcessEmailJobOutcome,
} from './process-email-job.command';

export type { ProcessEmailJobInput, ProcessEmailJobOutcome } from './process-email-job.command';

export class ProcessEmailJobHandler {
  constructor(
    private readonly uow: NotificationUnitOfWorkPort,
    private readonly mailSender: MailSenderPort,
    private readonly verificationClient: VerificationClientPort,
    private readonly leaseMs = 30_000,
  ) {}

  async execute(input: ProcessEmailJobInput): Promise<ProcessEmailJobOutcome> {
    const { event, attempt, maxAttempts, sourceTopic } = input;
    const { paymentId, payerId, recipientEmail } = event.payload;
    const isOtp = event.eventType === 'banking.email.otp-requested.v1';
    const kind = isOtp ? 'OTP_EMAIL' : 'RECEIPT_EMAIL';
    const reissue = isOtp && event.aggregateVersion > 1 ? event.payload.challengeId : undefined;
    const dedupeKey =
      kind + ':' + paymentId.toLowerCase() + (reissue ? ':' + reissue.toLowerCase() : '');

    const claim = await this.uow.executeInTransaction(async ({ deliveries, now }) => {
      const current = await deliveries.findByDedupeKey(dedupeKey);
      const claimedAt = await now();
      const delivery =
        current ?? EmailDelivery.create(kind, paymentId, recipientEmail, claimedAt, dedupeKey);
      const decision = delivery.claim(attempt, claimedAt, this.leaseMs);
      if (decision !== 'CLAIMED') return { kind: decision } as const;
      await deliveries.save(delivery);
      return { kind: 'CLAIMED', generation: delivery.attempts } as const;
    });
    if (claim.kind === 'BUSY') return { outcome: 'BUSY' };
    if (claim.kind !== 'CLAIMED') return { outcome: 'ALREADY_HANDLED' };

    const result =
      event.eventType === 'banking.email.otp-requested.v1'
        ? await this.sendOtpEmail(event)
        : await this.sendReceiptEmail(event);
    return this.uow.executeInTransaction(async ({ deliveries, outbox, now }) => {
      const delivery = await deliveries.findByDedupeKey(dedupeKey);
      const completedAt = await now();
      const exhausted = attempt >= maxAttempts;
      if (!delivery?.complete(claim.generation, completedAt, result, exhausted))
        return { outcome: 'BUSY' };
      await deliveries.save(delivery);
      if (result.kind === 'skipped') return { outcome: 'SKIPPED', reason: result.reason };

      const status =
        result.kind === 'sent' ? 'ACCEPTED_BY_SMTP' : (result.recordedStatus ?? 'FAILED');

      const deliveryVersion = isOtp
        ? (event.aggregateVersion - 1) * 10 + attempt
        : delivery.attempts;
      await outbox.publishDeliveryRecorded({
        kind,
        paymentId,
        payerId,
        deliveryVersion,
        status,
        ...(result.kind === 'failed' && { errorReason: result.reason }),
      });

      if (result.kind === 'sent') return { outcome: 'SENT' };
      await outbox.publishFailureAction({
        event,
        reason: result.reason,
        attempt,
        exhausted,
        sourceTopic,
        recordedAt: completedAt,
      });
      return exhausted
        ? { outcome: 'DLQ', reason: result.reason }
        : { outcome: 'RETRY', reason: result.reason };
    });
  }

  private async sendOtpEmail(
    event: Extract<EmailJobEvent, { eventType: 'banking.email.otp-requested.v1' }>,
  ): Promise<EmailSendResult> {
    const { paymentId, recipientEmail, challengeId } = event.payload;

    let claim;
    try {
      claim = await this.verificationClient.claimOtpDelivery(paymentId, challengeId);
    } catch (err) {
      return { kind: 'failed', reason: `VERIFICATION_GRPC_ERROR: ${(err as Error).message}` };
    }

    if (claim.kind === 'INACTIVE') {
      return { kind: 'skipped', reason: 'INACTIVE_OR_EXPIRED' };
    }

    if (claim.kind === 'NOT_FOUND') {
      return { kind: 'failed', reason: 'CHALLENGE_NOT_FOUND' };
    }

    if (claim.kind !== 'READY' || !/^\d{6}$/.test(claim.otpCode)) {
      return { kind: 'failed', reason: 'INVALID_OTP_PAYLOAD' };
    }

    let sendStatus: MailSendOutcome;
    try {
      sendStatus = await this.mailSender.sendOtp(
        claim.recipientEmail || recipientEmail,
        claim.otpCode,
      );
    } catch (err) {
      return {
        kind: 'failed',
        reason: `OTP SMTP error: ${(err as Error).message}`,
        recordedStatus: 'UNKNOWN',
      };
    }

    if (sendStatus === 'ACCEPTED_BY_SMTP') {
      return { kind: 'sent' };
    }
    return {
      kind: 'failed',
      reason: `OTP SMTP delivery returned ${sendStatus}`,
      recordedStatus: sendStatus === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
    };
  }

  private async sendReceiptEmail(
    event: Extract<EmailJobEvent, { eventType: 'banking.email.receipt-requested.v1' }>,
  ): Promise<EmailSendResult> {
    const { paymentId, recipientEmail, amountVnd } = event.payload;

    let sendStatus: MailSendOutcome;
    try {
      sendStatus = await this.mailSender.sendReceipt(recipientEmail, paymentId, amountVnd);
    } catch (err) {
      return {
        kind: 'failed',
        reason: `Receipt SMTP error: ${(err as Error).message}`,
        recordedStatus: 'UNKNOWN',
      };
    }

    if (sendStatus === 'ACCEPTED_BY_SMTP') {
      return { kind: 'sent' };
    }
    return {
      kind: 'failed',
      reason: `Receipt SMTP delivery returned ${sendStatus}`,
      recordedStatus: sendStatus === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
    };
  }
}
