import type {
  FinalizationContext,
  PaymentFinalizationUnitOfWork,
} from '../../ports/transactions/payment-settlement.unit-of-work.port';
import type { FinalizePaymentCommand } from './finalize-payment.command';

export class FinalizePaymentHandler {
  constructor(
    private readonly unitOfWork: PaymentFinalizationUnitOfWork,
    private readonly bankId: string,
  ) {}

  execute(command: FinalizePaymentCommand): Promise<boolean> {
    return this.unitOfWork.finalize(command.result, command.evidence, (context) =>
      this.apply(command, context),
    );
  }

  private async apply(
    { result, evidence }: FinalizePaymentCommand,
    context: FinalizationContext,
  ): Promise<boolean> {
    if (
      result.bankId !== this.bankId ||
      (evidence.source !== 'CALLBACK' &&
        result.paymentId.toLowerCase() !== evidence.expectedPaymentId.toLowerCase())
    ) {
      return context.quarantine('IDENTITY_MISMATCH');
    }
    const payment = await context.loadPayment();
    if (!payment) return context.quarantine('PAYMENT_MISSING');
    const assessment = payment.assessUniversityOutcome(result);
    if (assessment !== 'PENDING' && assessment !== 'REPLAY') return context.quarantine(assessment);
    if (evidence.source === 'CALLBACK' && !(await context.recordCallback(evidence.eventId))) {
      return context.quarantine('EVENT_ID_CONFLICT');
    }
    if (assessment === 'PENDING') {
      const transition = payment.settle(result, await context.activeHoldAmount());
      if (transition === 'HOLD_MISMATCH') return context.quarantine(transition);
      if (!(await context.persist(transition))) return context.quarantine('HOLD_NOT_COVERED');
    }
    await context.completeResolve();
    return true;
  }
}
