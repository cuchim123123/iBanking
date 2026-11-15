import type { UniversitySettlementPort } from '../../ports/external/university-settlement.port';
import type { PaymentDispatchPort } from '../../ports/transactions/payment-settlement.unit-of-work.port';
import { FinalizePaymentCommand } from '../finalize-payment/finalize-payment.command';
import type { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import type { ResolvePaymentCommand } from './resolve-payment.command';

export class ResolvePaymentHandler {
  constructor(
    private readonly dispatches: PaymentDispatchPort,
    private readonly university: UniversitySettlementPort,
    private readonly finalize: FinalizePaymentHandler,
  ) {}

  async execute({
    paymentId,
  }: ResolvePaymentCommand): Promise<'done' | 'waiting' | { retryAfterMs: number }> {
    const dispatch = await this.dispatches.permitDispatch(paymentId);
    if (!dispatch) return 'done';
    const { result: outcome, retryAfterMs } = await this.university.resolve(dispatch);
    if (!outcome || outcome.outcome === 'QUEUED') {
      return retryAfterMs === undefined ? 'waiting' : { retryAfterMs };
    }
    if (
      !(await this.finalize.execute(
        new FinalizePaymentCommand(outcome, { source: 'INQUIRY', expectedPaymentId: paymentId }),
      ))
    ) {
      throw new Error('University evidence conflicts with payment');
    }
    return 'done';
  }
}
