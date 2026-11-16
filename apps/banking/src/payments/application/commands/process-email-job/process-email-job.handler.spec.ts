import { describe, expect, it, vi } from 'vitest';
import type { EmailRequestEvent } from '@ibanking/contracts';
import type { ReceiptReadPort } from '../../ports/dao/receipt-read.dao.port';
import type { EmailDeliveryTrackingPort } from '../../ports/external/email-delivery-tracking.port';
import type { OtpMailPort } from '../../ports/external/otp-mail.port';
import type { ReceiptMailPort } from '../../ports/external/receipt-mail.port';
import type { OtpDeliveryUnitOfWork } from '../../ports/transactions/otp-delivery.unit-of-work.port';
import { ProcessEmailJobHandler } from './process-email-job.handler';

const payerId = '11111111-1111-4111-8111-111111111111';
const paymentId = '22222222-2222-4222-8222-222222222222';

const otpEvent: EmailRequestEvent = {
  eventId: '33333333-3333-4333-8333-333333333333',
  schemaVersion: 1,
  aggregateType: 'EmailJob',
  aggregateId: paymentId,
  aggregateVersion: 1,
  payerId,
  payerSeq: '2',
  occurredAtUs: '2026-11-16T01:00:00.000000Z',
  eventType: 'banking.email.otp-requested.v1',
  payload: {
    kind: 'OTP_EMAIL',
    paymentId,
    payerId,
    recipientEmail: 'payer@example.test',
    expiresAt: '2026-11-16T01:05:00.000000Z',
  },
};

const receiptEvent: EmailRequestEvent = {
  eventId: '44444444-4444-4444-8444-444444444444',
  schemaVersion: 1,
  aggregateType: 'EmailJob',
  aggregateId: paymentId,
  aggregateVersion: 1,
  payerId,
  payerSeq: '7',
  occurredAtUs: '2026-11-16T01:01:00.000000Z',
  eventType: 'banking.email.receipt-requested.v1',
  payload: {
    kind: 'RECEIPT_EMAIL',
    paymentId,
    payerId,
    recipientEmail: 'payer@example.test',
    amountVnd: '800000',
    completedAt: '2026-11-16T01:01:00.000000Z',
  },
};

function createDeps() {
  const deliveries: OtpDeliveryUnitOfWork = {
    claimDeliveryTarget: vi.fn(async () => ({
      kind: 'ready' as const,
      recipientEmail: 'payer@example.test',
      otp: '123456',
    })),
    recordDeliveryOutcome: vi.fn(async () => {}),
  };
  const receipts: ReceiptReadPort = {
    findReceiptTarget: vi.fn(async () => ({
      email: 'payer@example.test',
      amount: '800000',
    })),
  };
  const otpMail: OtpMailPort = {
    send: vi.fn(async () => 'ACCEPTED_BY_SMTP' as const),
  };
  const receiptMail: ReceiptMailPort = {
    sendReceipt: vi.fn(async () => {}),
  };
  const tracking: EmailDeliveryTrackingPort = {
    isTerminallyHandled: vi.fn(async () => false),
    recordOtpAttemptFailure: vi.fn(async () => {}),
    recordOtpExhaustedDlq: vi.fn(async () => {}),
    recordOtpCompleted: vi.fn(async () => {}),
    recordReceiptOutcome: vi.fn(async () => {}),
  };

  return {
    handler: new ProcessEmailJobHandler(deliveries, receipts, otpMail, receiptMail, tracking),
    deliveries,
    receipts,
    otpMail,
    receiptMail,
    tracking,
  };
}

describe('ProcessEmailJobHandler', () => {
  it('claims encrypted OTP, sends via SMTP, records outcome, and skips duplicate replays', async () => {
    const deps = createDeps();

    await expect(
      deps.handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 4 }),
    ).resolves.toEqual({ outcome: 'SENT' });
    expect(deps.deliveries.claimDeliveryTarget).toHaveBeenCalledWith(paymentId);
    expect(deps.otpMail.send).toHaveBeenCalledWith('payer@example.test', '123456');
    expect(deps.deliveries.recordDeliveryOutcome).toHaveBeenCalledWith(
      paymentId,
      'ACCEPTED_BY_SMTP',
    );
    expect(deps.tracking.recordOtpCompleted).toHaveBeenCalledWith({
      paymentId,
      attempt: 1,
      status: 'ACCEPTED_BY_SMTP',
    });

    vi.mocked(deps.tracking.isTerminallyHandled).mockResolvedValueOnce(true);
    await expect(
      deps.handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 4 }),
    ).resolves.toEqual({ outcome: 'ALREADY_HANDLED' });
    expect(deps.deliveries.claimDeliveryTarget).toHaveBeenCalledTimes(1);
  });

  it('skips expired OTP challenges cleanly without calling SMTP or retrying', async () => {
    const deps = createDeps();
    vi.mocked(deps.deliveries.claimDeliveryTarget).mockResolvedValueOnce({
      kind: 'skip',
      reason: 'INACTIVE_OR_EXPIRED',
    });

    await expect(
      deps.handler.execute({ event: otpEvent, attempt: 2, maxAttempts: 4 }),
    ).resolves.toEqual({ outcome: 'SKIPPED', reason: 'INACTIVE_OR_EXPIRED' });
    expect(deps.otpMail.send).not.toHaveBeenCalled();
    expect(deps.tracking.recordOtpCompleted).toHaveBeenCalledWith({
      paymentId,
      attempt: 2,
      status: 'SKIPPED_EXPIRED',
      lastError: 'INACTIVE_OR_EXPIRED',
    });
  });

  it('routes OTP transient failures across 15s and 60s tiers before exhausting to DLQ', async () => {
    const deps = createDeps();
    vi.mocked(deps.otpMail.send).mockResolvedValue('UNKNOWN');

    await expect(
      deps.handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 4 }),
    ).resolves.toMatchObject({ outcome: 'RETRY', delayTier: '15s' });
    await expect(
      deps.handler.execute({ event: otpEvent, attempt: 2, maxAttempts: 4 }),
    ).resolves.toMatchObject({ outcome: 'RETRY', delayTier: '60s' });
    await expect(
      deps.handler.execute({ event: otpEvent, attempt: 4, maxAttempts: 4 }),
    ).resolves.toMatchObject({ outcome: 'DLQ' });

    expect(deps.tracking.recordOtpExhaustedDlq).toHaveBeenCalledWith({
      paymentId,
      attempt: 4,
      lastError: 'OTP SMTP delivery returned UNKNOWN',
    });
  });

  it('sends receipt emails and transitions retry -> DLQ without touching payment status', async () => {
    const deps = createDeps();
    vi.mocked(deps.receiptMail.sendReceipt).mockRejectedValueOnce(new Error('Mailpit down'));

    await expect(
      deps.handler.execute({ event: receiptEvent, attempt: 1, maxAttempts: 4 }),
    ).resolves.toEqual({ outcome: 'RETRY', delayTier: '15s', reason: 'Mailpit down' });
    expect(deps.tracking.recordReceiptOutcome).toHaveBeenCalledWith({
      paymentId,
      payerId,
      attempt: 1,
      status: 'UNKNOWN',
      lastError: 'Mailpit down',
      emitDeliveryEvent: true,
    });

    vi.mocked(deps.receiptMail.sendReceipt).mockRejectedValueOnce(new Error('Still down'));
    await expect(
      deps.handler.execute({ event: receiptEvent, attempt: 4, maxAttempts: 4 }),
    ).resolves.toEqual({ outcome: 'DLQ', reason: 'Still down' });
    expect(deps.tracking.recordReceiptOutcome).toHaveBeenLastCalledWith({
      paymentId,
      payerId,
      attempt: 4,
      status: 'DLQ',
      lastError: 'Still down',
      emitDeliveryEvent: true,
    });
  });
});
