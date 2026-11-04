import type { SettlementPort, UniversitySettlementPort } from '../../ports/settlement.ports';
import type { ResolvePaymentCommand } from './resolve-payment.command';

export class ResolvePaymentHandler {
  constructor(private readonly store: SettlementPort, private readonly university: UniversitySettlementPort) {}

  async execute({ paymentId }: ResolvePaymentCommand): Promise<'done' | 'waiting' | { retryAfterMs: number }> {
    const dispatch = await this.store.permitDispatch(paymentId);
    if (!dispatch) return 'done';
    const { result: outcome, retryAfterMs } = await this.university.resolve(dispatch);
    if (!outcome || outcome.outcome === 'QUEUED') {
      return retryAfterMs === undefined ? 'waiting' : { retryAfterMs };
    }
    if (!await this.store.apply(outcome, { source: 'INQUIRY', expectedPaymentId: paymentId })) {
      throw new Error('University evidence conflicts with payment');
    }
    return 'done';
  }
}
