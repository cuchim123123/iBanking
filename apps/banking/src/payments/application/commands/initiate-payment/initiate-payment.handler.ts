import type { TuitionReadPort } from '../../../../tuition-lookup/application/ports/tuition-read.port';
import type { Failure, OtpMailPort, PaymentInitiationPort, Pending } from '../../ports/payment.ports';
import type { InitiatePaymentCommand } from './initiate-payment.command';

export class InitiatePaymentHandler {
  constructor(
    private readonly commands: PaymentInitiationPort,
    private readonly tuition: TuitionReadPort,
    private readonly mail: OtpMailPort,
    private readonly termsVersion: string,
  ) {}

  async execute({ data: input }: InitiatePaymentCommand): Promise<Pending | Failure> {
    const replay = await this.commands.findInitiation(input);
    if (replay) return replay;
    if (input.termsVersion !== this.termsVersion) return { error: 'INVALID_TERMS_VERSION' };
    const result = await this.tuition.lookup(input.studentId);
    if (result.kind === 'unavailable') return { error: 'DEPENDENCY_UNAVAILABLE' };
    if (result.kind === 'missing' || result.obligation.obligationId !== input.invoiceId) {
      return { error: 'INVOICE_NOT_FOUND' };
    }
    if (result.obligation.status === 'PAID') return { error: 'INVOICE_ALREADY_PAID' };

    const issued = await this.commands.issue(input, result.obligation);
    if ('error' in issued) return issued;
    if (issued.mail) {
      const delivery = await this.mail.send(issued.mail.recipient, issued.mail.otp);
      await this.commands.recordDelivery(issued.pending.paymentId, delivery);
    }
    return issued.pending;
  }
}
