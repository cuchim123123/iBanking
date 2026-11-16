import type { EmailRequestEvent } from '@ibanking/contracts';
import type { ReceiptReadPort } from '../../ports/dao/receipt-read.dao.port';
import type { EmailDeliveryTrackingPort } from '../../ports/external/email-delivery-tracking.port';
import type { OtpMailPort } from '../../ports/external/otp-mail.port';
import type { ReceiptMailPort } from '../../ports/external/receipt-mail.port';
import type { OtpDeliveryUnitOfWork } from '../../ports/transactions/otp-delivery.unit-of-work.port';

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

function normalizeErrorReason(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : '';
  return (message || fallback).slice(0, 256);
}

/**
 * Pure application use-case handling asynchronous Kafka email requests (`OTP_EMAIL` claim-check
 * and `RECEIPT_EMAIL`) with idempotent terminal deduplication, retry-tier classification, and DLQ routing.
 */
export class ProcessEmailJobHandler {
  constructor(
    private readonly deliveries: OtpDeliveryUnitOfWork,
    private readonly receipts: ReceiptReadPort,
    private readonly otpMail: OtpMailPort,
    private readonly receiptMail: ReceiptMailPort,
    private readonly tracking: EmailDeliveryTrackingPort,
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
    const { paymentId } = event.payload;
    if (await this.tracking.isTerminallyHandled('OTP_EMAIL', paymentId)) {
      return { outcome: 'ALREADY_HANDLED' };
    }

    const target = await this.deliveries.claimDeliveryTarget(paymentId);
    if (target.kind === 'skip') {
      await this.tracking.recordOtpCompleted({
        paymentId,
        attempt,
        status: 'SKIPPED_EXPIRED',
        lastError: target.reason,
      });
      return { outcome: 'SKIPPED', reason: target.reason };
    }

    const status = await this.otpMail.send(target.recipientEmail, target.otp);
    if (status === 'ACCEPTED_BY_SMTP') {
      await this.deliveries.recordDeliveryOutcome(paymentId, 'ACCEPTED_BY_SMTP');
      await this.tracking.recordOtpCompleted({
        paymentId,
        attempt,
        status: 'ACCEPTED_BY_SMTP',
      });
      return { outcome: 'SENT' };
    }

    const reason = `OTP SMTP delivery returned ${status}`;
    if (attempt >= maxAttempts) {
      await this.tracking.recordOtpExhaustedDlq({
        paymentId,
        attempt,
        lastError: reason,
      });
      return { outcome: 'DLQ', reason };
    }

    const mappedStatus = status === 'FAILED' ? 'FAILED' : 'UNKNOWN';
    await this.deliveries.recordDeliveryOutcome(paymentId, mappedStatus);
    await this.tracking.recordOtpAttemptFailure({
      paymentId,
      attempt,
      status: mappedStatus,
      lastError: reason,
    });
    return {
      outcome: 'RETRY',
      delayTier: attempt === 1 ? '15s' : '60s',
      reason,
    };
  }

  private async processReceiptEmail(
    event: Extract<EmailRequestEvent, { eventType: 'banking.email.receipt-requested.v1' }>,
    attempt: number,
    maxAttempts: number,
  ): Promise<ProcessEmailJobOutcome> {
    const { paymentId } = event.payload;
    if (await this.tracking.isTerminallyHandled('RECEIPT_EMAIL', paymentId)) {
      return { outcome: 'ALREADY_HANDLED' };
    }

    const receipt = await this.receipts.findReceiptTarget(paymentId);
    if (!receipt) {
      return { outcome: 'DLQ', reason: 'Receipt work has no successful payment' };
    }

    try {
      await this.receiptMail.sendReceipt(receipt.email, paymentId, receipt.amount);
      await this.tracking.recordReceiptOutcome({
        paymentId,
        payerId: event.payerId,
        attempt,
        status: 'ACCEPTED_BY_SMTP',
        emitDeliveryEvent: true,
      });
      return { outcome: 'SENT' };
    } catch (error) {
      const reason = normalizeErrorReason(error, 'Receipt SMTP delivery failed');
      if (attempt >= maxAttempts) {
        await this.tracking.recordReceiptOutcome({
          paymentId,
          payerId: event.payerId,
          attempt,
          status: 'DLQ',
          lastError: reason,
          emitDeliveryEvent: true,
        });
        return { outcome: 'DLQ', reason };
      }

      await this.tracking.recordReceiptOutcome({
        paymentId,
        payerId: event.payerId,
        attempt,
        status: 'UNKNOWN',
        lastError: reason,
        emitDeliveryEvent: attempt === 1,
      });
      return {
        outcome: 'RETRY',
        delayTier: attempt === 1 ? '15s' : '60s',
        reason,
      };
    }
  }
}
