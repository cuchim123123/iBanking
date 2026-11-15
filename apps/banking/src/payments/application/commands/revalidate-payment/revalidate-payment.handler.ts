import type { UniversitySettlementPort } from '../../ports/external/university-settlement.port';
import type { PaymentHoldPort } from '../../ports/transactions/payment-settlement.unit-of-work.port';
import type { RevalidatePaymentCommand } from './revalidate-payment.command';

export class RevalidatePaymentHandler {
  constructor(
    private readonly holds: PaymentHoldPort,
    private readonly university: UniversitySettlementPort,
  ) {}

  async execute({ paymentId }: RevalidatePaymentCommand): Promise<'done'> {
    const payment = await this.holds.awaitingHold(paymentId);
    if (!payment) return 'done';

    const lookup = await this.university.lookupObligation(payment.obligationId);
    if (lookup.kind === 'unavailable') {
      throw new Error('University unavailable for revalidation');
    }
    const currentTuition = lookup.kind === 'missing' ? null : lookup.obligation;

    await this.holds.withHoldTransaction(paymentId, async (context) => {
      const locked = await context.lockPayment();
      if (!locked || !locked.holdRequest()) return;

      const decision = locked.revalidateTuition(currentTuition);
      if (decision !== 'ELIGIBLE') {
        locked.failBeforeHold(decision);
        await context.saveFailed(locked);
        return;
      }

      const claimed = await context.claimObligationGuard(locked.obligationId);
      if (!claimed) {
        locked.declineHold('GUARD_OCCUPIED');
        await context.saveFailed(locked);
        return;
      }

      const reserved = await context.reserveFunds(locked.amountVnd);
      if (!reserved) {
        await context.releaseObligationGuard();
        locked.declineHold('BALANCE_UNAVAILABLE');
        await context.saveFailed(locked);
        return;
      }

      const envelope = locked.placeHold(await context.acceptUntilDeadline());
      await context.saveHeld(locked, envelope);
    });

    return 'done';
  }
}
