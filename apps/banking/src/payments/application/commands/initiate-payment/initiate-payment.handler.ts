import { randomUUID } from 'node:crypto';
import type { TuitionReadPort } from '../../../../tuition-lookup/application/ports/tuition-read.port';
import {
  StudentLookupId,
  TuitionObligationSummary,
} from '../../../../tuition-lookup/domain/tuition-obligation-summary';
import { Payment } from '../../../domain/payment';
import { PaymentInitiation } from '../../../domain/payment-initiation';
import type { OtpDeliveryQueuePort } from '../../ports/external/otp-delivery-queue.port';
import type { PaymentInitiationUnitOfWork } from '../../ports/transactions/payment-initiation.unit-of-work.port';
import type { Failure, Pending } from '../../shared/payment.types';
import type { InitiatePaymentCommand } from './initiate-payment.command';

export class InitiatePaymentHandler {
  constructor(
    private readonly commands: PaymentInitiationUnitOfWork,
    private readonly tuition: TuitionReadPort,
    private readonly otpQueue: OtpDeliveryQueuePort,
    private readonly termsVersion: string,
    private readonly otpIssuanceLimit: number,
  ) {}

  async execute({ data: input }: InitiatePaymentCommand): Promise<Pending | Failure> {
    const normalizedInput: InitiatePaymentCommand['data'] = {
      ...input,
      invoiceId: input.invoiceId.trim().toLowerCase(),
      studentId: StudentLookupId.from(input.studentId).value,
      termsVersion: input.termsVersion.trim(),
    };

    const replay = await this.commands.findInitiation(normalizedInput);
    if (replay) return replay;

    const initiation = new PaymentInitiation(
      normalizedInput.invoiceId,
      normalizedInput.termsVersion,
      normalizedInput.studentId,
    );
    if (!initiation.acceptsTerms(this.termsVersion)) {
      return { error: 'INVALID_TERMS_VERSION' };
    }

    const obligationResult = await this.tuition.lookupObligation(normalizedInput.invoiceId);
    if (obligationResult.kind === 'unavailable') return { error: 'DEPENDENCY_UNAVAILABLE' };
    if (obligationResult.kind === 'missing') return { error: 'INVOICE_NOT_FOUND' };

    const { obligation } = obligationResult;
    TuitionObligationSummary.reconstitute(obligation);
    const rejection = initiation.checkTuition(obligation);
    if (rejection) return { error: rejection };

    const outcome = await this.commands.initiateTransaction(normalizedInput, async (context) => {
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
        obligationId: normalizedInput.invoiceId,
        studentId: normalizedInput.studentId,
        amountVnd: obligation.amountVnd,
        version: obligation.version,
      });

      return context.persistInitiation(
        payment,
        normalizedInput.termsVersion,
        payer.recipientEmail,
        payer.accountId,
        obligation.fullName,
      );
    });

    if ('error' in outcome) return outcome;
    if ('enqueuedOtp' in outcome) {
      this.otpQueue.scheduleImmediate();
      return outcome.pending;
    }
    return outcome;
  }
}
