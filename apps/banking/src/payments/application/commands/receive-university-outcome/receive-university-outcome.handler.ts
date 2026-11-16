import { FinalizePaymentCommand } from '../finalize-payment/finalize-payment.command';
import type { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import type { ReceiveUniversityOutcomeCommand } from './receive-university-outcome.command';

export class ReceiveUniversityOutcomeHandler {
  constructor(private readonly finalize: FinalizePaymentHandler) {}

  execute({ callback }: ReceiveUniversityOutcomeCommand): Promise<boolean> {
    return this.finalize.execute(
      new FinalizePaymentCommand(callback.result, {
        source: 'CALLBACK',
        eventId: callback.eventId,
      }),
    );
  }
}
