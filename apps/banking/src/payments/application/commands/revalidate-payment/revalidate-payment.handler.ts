import type { SettlementPort, UniversitySettlementPort } from '../../ports/settlement.ports';
import type { RevalidatePaymentCommand } from './revalidate-payment.command';

export class RevalidatePaymentHandler {
  constructor(private readonly store: SettlementPort, private readonly university: UniversitySettlementPort) {}

  async execute({ paymentId }: RevalidatePaymentCommand): Promise<'done'> {
    const payment = await this.store.awaitingHold(paymentId);
    if (!payment) return 'done';
    const result = await this.university.lookupObligation(payment.obligationId);
    if (result.kind === 'unavailable') throw new Error('University unavailable for revalidation');
    const decision = payment.revalidateTuition(result.kind === 'missing' ? null : result.obligation);
    if (decision === 'ELIGIBLE') await this.store.reserve(paymentId);
    else await this.store.failBeforeHold(paymentId, decision);
    return 'done';
  }
}
