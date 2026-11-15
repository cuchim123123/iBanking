import type { OtpMailPort } from '../../ports/external/otp-mail.port';
import type { OtpDeliveryUnitOfWork } from '../../ports/transactions/otp-delivery.unit-of-work.port';
import type { SendOtpCommand } from './send-otp.command';

export class SendOtpHandler {
  constructor(
    private readonly deliveries: OtpDeliveryUnitOfWork,
    private readonly mail: OtpMailPort,
  ) {}

  async execute({ paymentId }: SendOtpCommand): Promise<'done'> {
    const target = await this.deliveries.claimDeliveryTarget(paymentId);
    if (target.kind === 'skip') return 'done';

    const delivery = await this.mail.send(target.recipientEmail, target.otp);
    await this.deliveries.recordDeliveryOutcome(paymentId, delivery);

    if (delivery !== 'ACCEPTED_BY_SMTP') {
      throw new Error('OTP email delivery pending retry: ' + delivery);
    }

    return 'done';
  }
}
