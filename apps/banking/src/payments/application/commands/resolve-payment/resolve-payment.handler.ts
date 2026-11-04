import type { SettlementPort, UniversitySettlementPort } from '../../ports/settlement.ports';
import type { ResolvePaymentCommand } from './resolve-payment.command';
import { FinalizePaymentCommand } from '../finalize-payment/finalize-payment.command';
import type { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';

export class ResolvePaymentHandler {
  constructor(private readonly store: Pick<SettlementPort, 'permitDispatch'>,
    private readonly university: UniversitySettlementPort, private readonly finalize: FinalizePaymentHandler) {}

  async execute({ paymentId }: ResolvePaymentCommand): Promise<'done' | 'waiting' | { retryAfterMs: number }> {
    const dispatch = await this.store.permitDispatch(paymentId);
    if (!dispatch) return 'done';
    const { result: outcome, retryAfterMs } = await this.university.resolve(dispatch);
    if (!outcome || outcome.outcome === 'QUEUED') {
      return retryAfterMs === undefined ? 'waiting' : { retryAfterMs };
    }
    if (!await this.finalize.execute(new FinalizePaymentCommand(outcome, { source: 'INQUIRY', expectedPaymentId: paymentId }))) {
      throw new Error('University evidence conflicts with payment');
    }
    return 'done';
  }
}
