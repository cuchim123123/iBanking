import { describe, expect, it, vi } from 'vitest';
import type { OtpMailPort } from '../../ports/external/otp-mail.port';
import type { OtpDeliveryUnitOfWork } from '../../ports/transactions/otp-delivery.unit-of-work.port';
import { SendOtpCommand } from './send-otp.command';
import { SendOtpHandler } from './send-otp.handler';

const paymentId = '33333333-3333-4333-8333-333333333333';

describe('SendOtpHandler', () => {
  it('skips SMTP sending when challenge is inactive or expired', async () => {
    const deliveries: OtpDeliveryUnitOfWork = {
      claimDeliveryTarget: vi
        .fn()
        .mockResolvedValue({ kind: 'skip', reason: 'INACTIVE_OR_EXPIRED' }),
      recordDeliveryOutcome: vi.fn(),
    };
    const mail: OtpMailPort = { send: vi.fn() };

    const handler = new SendOtpHandler(deliveries, mail);

    await expect(handler.execute(new SendOtpCommand(paymentId))).resolves.toBe('done');
    expect(mail.send).not.toHaveBeenCalled();
    expect(deliveries.recordDeliveryOutcome).not.toHaveBeenCalled();
  });

  it('records ACCEPTED_BY_SMTP and completes outbox work when mail is accepted', async () => {
    const deliveries: OtpDeliveryUnitOfWork = {
      claimDeliveryTarget: vi.fn().mockResolvedValue({
        kind: 'ready',
        recipientEmail: 'payer@example.test',
        otp: '123456',
      }),
      recordDeliveryOutcome: vi.fn().mockResolvedValue(undefined),
    };
    const mail: OtpMailPort = { send: vi.fn().mockResolvedValue('ACCEPTED_BY_SMTP') };

    const handler = new SendOtpHandler(deliveries, mail);

    await expect(handler.execute(new SendOtpCommand(paymentId))).resolves.toBe('done');
    expect(mail.send).toHaveBeenCalledWith('payer@example.test', '123456');
    expect(deliveries.recordDeliveryOutcome).toHaveBeenCalledWith(paymentId, 'ACCEPTED_BY_SMTP');
  });

  it('persists transient delivery state and throws so WorkRunner schedules automatic retry', async () => {
    const deliveries: OtpDeliveryUnitOfWork = {
      claimDeliveryTarget: vi.fn().mockResolvedValue({
        kind: 'ready',
        recipientEmail: 'payer@example.test',
        otp: '123456',
      }),
      recordDeliveryOutcome: vi.fn().mockResolvedValue(undefined),
    };
    const mail: OtpMailPort = { send: vi.fn().mockResolvedValue('UNKNOWN') };

    const handler = new SendOtpHandler(deliveries, mail);

    await expect(handler.execute(new SendOtpCommand(paymentId))).rejects.toThrow(
      /OTP email delivery pending retry/,
    );
    expect(deliveries.recordDeliveryOutcome).toHaveBeenCalledWith(paymentId, 'UNKNOWN');
  });
});
