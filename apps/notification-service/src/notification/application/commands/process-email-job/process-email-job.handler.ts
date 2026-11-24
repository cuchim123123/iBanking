import { ClaimOtpDeliveryResult, type EmailRequestEvent } from '@ibanking/contracts';
import { type DeliveryKind, EmailDelivery } from '../../../domain/entities/email-delivery.entity';
import { type MailSenderPort, type MailSendOutcome } from '../../ports/mail-sender.port';
import { type NotificationUnitOfWorkPort } from '../../ports/notification-unit-of-work.port';
import { type VerificationClientPort } from '../../ports/verification-client.port';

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

type StrategySendStepResult =
  | { readonly kind: 'sent' }
  | { readonly kind: 'skipped'; readonly reason: string }
  | {
      readonly kind: 'failed';
      readonly reason: string;
      readonly recordedStatus?: 'FAILED' | 'UNKNOWN';
    };

interface EmailDispatchStrategy {
  readonly kind: DeliveryKind;
  executeSend(event: EmailRequestEvent): Promise<StrategySendStepResult>;
}

/**
 * Coordinates the 3-phase transactional lifecycle (TX1 claim IN_PROGRESS -> unlocked external I/O
 * via per-kind Strategy -> TX2 atomic status + outbox emission).
 */
export class ProcessEmailJobHandler {
  private readonly strategies: ReadonlyMap<EmailRequestEvent['eventType'], EmailDispatchStrategy>;

  constructor(
    private readonly uow: NotificationUnitOfWorkPort,
    private readonly mailSender: MailSenderPort,
    private readonly verificationClient: VerificationClientPort,
  ) {
    this.strategies = new Map<EmailRequestEvent['eventType'], EmailDispatchStrategy>([
      [
        'banking.email.otp-requested.v1',
        {
          kind: 'OTP_EMAIL',
          executeSend: (event) =>
            this.sendOtpEmail(
              event as Extract<EmailRequestEvent, { eventType: 'banking.email.otp-requested.v1' }>,
            ),
        },
      ],
      [
        'banking.email.receipt-requested.v1',
        {
          kind: 'RECEIPT_EMAIL',
          executeSend: (event) =>
            this.sendReceiptEmail(
              event as Extract<
                EmailRequestEvent,
                { eventType: 'banking.email.receipt-requested.v1' }
              >,
            ),
        },
      ],
    ]);
  }

  async execute(input: ProcessEmailJobInput): Promise<ProcessEmailJobOutcome> {
    const strategy = this.strategies.get(input.event.eventType);
    if (!strategy) {
      throw new Error(
        `Unsupported email event type: ${(input.event as { eventType?: string }).eventType}`,
      );
    }

    const { paymentId, payerId, recipientEmail } = input.event.payload;
    const isReissuedOtp =
      input.event.eventType === 'banking.email.otp-requested.v1' &&
      Boolean(input.event.payload.challengeId) &&
      input.event.aggregateVersion > 1;
    const dedupeKey = isReissuedOtp
      ? `${strategy.kind}:${paymentId.toLowerCase()}:${(input.event as Extract<EmailRequestEvent, { eventType: 'banking.email.otp-requested.v1' }>).payload.challengeId!.toLowerCase()}`
      : `${strategy.kind}:${paymentId.toLowerCase()}`;

    // Phase 1 (Short TX 1): Check terminal state and claim IN_PROGRESS without holding PG locks during I/O
    const claimResult = await this.uow.executeInTransaction(async ({ deliveries }) => {
      let delivery = await deliveries.findByDedupeKey(dedupeKey);
      if (delivery && delivery.isTerminal()) {
        return { kind: 'already_handled' as const };
      }

      if (!delivery) {
        delivery = EmailDelivery.create(strategy.kind, paymentId, recipientEmail, dedupeKey);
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
    const deliveryVersion =
      input.event.eventType === 'banking.email.otp-requested.v1' && input.event.aggregateVersion > 1
        ? (input.event.aggregateVersion - 1) * 10 + delivery.attempts
        : delivery.attempts;

    // Phase 2 (Unlocked External I/O)
    const sendResult = await strategy.executeSend(input.event);

    // Phase 3 (Short TX 2)
    if (sendResult.kind === 'skipped') {
      await this.uow.executeInTransaction(async ({ deliveries }) => {
        delivery.recordSkipped(sendResult.reason);
        await deliveries.save(delivery);
      });
      return { outcome: 'SKIPPED', reason: sendResult.reason };
    }

    if (sendResult.kind === 'sent') {
      await this.uow.executeInTransaction(async ({ deliveries, outbox }) => {
        delivery.recordSuccess();
        await deliveries.save(delivery);
        await outbox?.publishDeliveryRecorded({
          kind: strategy.kind,
          paymentId,
          payerId,
          deliveryVersion,
          status: 'ACCEPTED_BY_SMTP',
        });
      });
      return { outcome: 'SENT' };
    }

    return this.persistFailureAndEvent({
      delivery,
      payerId,
      deliveryVersion,
      attempt: input.attempt,
      maxAttempts: input.maxAttempts,
      reason: sendResult.reason,
      recordedStatus: sendResult.recordedStatus,
    });
  }

  private async sendOtpEmail(
    event: Extract<EmailRequestEvent, { eventType: 'banking.email.otp-requested.v1' }>,
  ): Promise<StrategySendStepResult> {
    const { paymentId, recipientEmail, challengeId } = event.payload;

    let claim;
    try {
      claim = await this.verificationClient.claimOtpDelivery(paymentId, challengeId);
    } catch (err) {
      return { kind: 'failed', reason: `VERIFICATION_GRPC_ERROR: ${(err as Error).message}` };
    }

    if (
      claim.result === ClaimOtpDeliveryResult.EXPIRED ||
      claim.result === ClaimOtpDeliveryResult.ALREADY_CONSUMED
    ) {
      return { kind: 'skipped', reason: 'INACTIVE_OR_EXPIRED' };
    }

    if (claim.result === ClaimOtpDeliveryResult.NOT_FOUND) {
      return { kind: 'failed', reason: 'CHALLENGE_NOT_FOUND' };
    }

    if (!claim.otp_code || !/^\d{6}$/.test(claim.otp_code)) {
      return { kind: 'failed', reason: 'INVALID_OTP_PAYLOAD' };
    }

    let sendStatus: MailSendOutcome;
    try {
      sendStatus = await this.mailSender.sendOtp(
        claim.recipient_email || recipientEmail,
        claim.otp_code,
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
    event: Extract<EmailRequestEvent, { eventType: 'banking.email.receipt-requested.v1' }>,
  ): Promise<StrategySendStepResult> {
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

  private async persistFailureAndEvent(input: {
    delivery: EmailDelivery;
    payerId: string;
    deliveryVersion: number;
    attempt: number;
    maxAttempts: number;
    reason: string;
    recordedStatus?: 'FAILED' | 'UNKNOWN';
  }): Promise<ProcessEmailJobOutcome> {
    const isExhausted = input.attempt >= input.maxAttempts;
    const failureStatus = input.recordedStatus ?? 'FAILED';
    await this.uow.executeInTransaction(async ({ deliveries, outbox }) => {
      input.delivery.recordFailure(input.reason, isExhausted, failureStatus);
      await deliveries.save(input.delivery);
      await outbox?.publishDeliveryRecorded({
        kind: input.delivery.kind,
        paymentId: input.delivery.paymentId,
        payerId: input.payerId,
        deliveryVersion: input.deliveryVersion,
        status: failureStatus,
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
