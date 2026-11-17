import { uuidv7 } from '@ibanking/contracts';
import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';
import type { DecideConfirmationCommand } from './decide-confirmation.command';

export class DecideConfirmationHandler {
  constructor(
    private readonly uow: ConfirmationUnitOfWork,
    private readonly bankId: string,
  ) {}

  async execute({ paymentId }: DecideConfirmationCommand): Promise<'done'> {
    await this.uow.inDecisionTransaction(this.bankId, paymentId, async (context) => {
      const operation = await context.loadOperation();
      if (!operation || operation.isTerminal) return;

      const obligation = await context.lockObligation(operation.requestEnvelope.obligationId);
      const now = await context.now();
      const outcome = operation.decide(obligation, now, () => uuidv7());
      if (outcome.kind === 'ALREADY_TERMINAL') return;

      if (outcome.result.outcome === 'ACCEPTED') {
        if (!obligation) throw new Error('Accepted decision requires an obligation');
        await context.markObligationPaid(obligation, now, outcome.result.settlementId);
      }

      await context.finish(now, outcome.result);
    });

    return 'done';
  }
}
