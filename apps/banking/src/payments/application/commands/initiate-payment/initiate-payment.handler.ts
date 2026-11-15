import { randomUUID } from 'node:crypto';
import type { TuitionReadPort } from '../../../../tuition-lookup/application/ports/tuition-read.port';
import { Payment } from '../../../domain/payment';
import { PaymentInitiation } from '../../../domain/payment-initiation';
import type { OtpMailPort } from '../../ports/external/otp-mail.port';
import type { PaymentInitiationUnitOfWork } from '../../ports/transactions/payment-initiation.unit-of-work.port';
import type { Failure, Pending } from '../../shared/payment.types';
import type { InitiatePaymentCommand } from './initiate-payment.command';

export class InitiatePaymentHandler {
  constructor(
    private readonly commands: PaymentInitiationUnitOfWork,
    private readonly tuition: TuitionReadPort,
    private readonly mail: OtpMailPort,
    private readonly termsVersion: string,
    private readonly otpIssuanceLimit: number,
  ) {}

  async execute({ data: input }: InitiatePaymentCommand): Promise<Pending | Failure> {
    const replay = await this.commands.findInitiation(input);
    if (replay) return replay;

    const initiation = new PaymentInitiation(input.invoiceId, input.termsVersion, input.studentId);
    if (!initiation.acceptsTerms(this.termsVersion)) {
      return { error: 'INVALID_TERMS_VERSION' };
    }

    const obligationResult = await this.tuition.lookupObligation(input.invoiceId);
    if (obligationResult.kind === 'unavailable') return { error: 'DEPENDENCY_UNAVAILABLE' };
    if (obligationResult.kind === 'missing') return { error: 'INVOICE_NOT_FOUND' };

    const { obligation } = obligationResult;
    const rejection = initiation.checkTuition(obligation);
    if (rejection) return { error: rejection };

    const outcome = await this.commands.initiateTransaction(input, async (context) => {
      const txReplay = await context.findReplay();
      if (txReplay) return txReplay;

      const payer = await context.loadPayerState();
      if (!payer) return { error: 'WALLET_NOT_FOUND' } satisfies Failure;

      if (!PaymentInitiation.canAfford(payer.availableVnd, obligation.amountVnd)) {
        return { error: 'INSUFFICIENT_FUNDS' } satisfies Failure;
      }

      if (
        PaymentInitiation.issuanceLimitReached(payer.recentIssuanceCount, this.otpIssuanceLimit)
      ) {
        return { error: 'RATE_LIMITED' } satisfies Failure;
      }

      const payment = Payment.start(randomUUID(), {
        obligationId: input.invoiceId,
        amountVnd: obligation.amountVnd,
        version: obligation.version,
      });

      return context.persistInitiation(
        payment,
        input.termsVersion,
        payer.recipientEmail,
        payer.accountId,
      );
    });

    if ('error' in outcome) return outcome;
    if ('mail' in outcome) {
      const delivery = await this.mail.send(outcome.mail.recipient, outcome.mail.otp);
      await this.commands.recordDelivery(outcome.pending.paymentId, delivery);
      return outcome.pending;
    }
    return outcome;
  }
}
