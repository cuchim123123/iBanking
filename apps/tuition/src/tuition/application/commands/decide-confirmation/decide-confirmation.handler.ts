import { Settlement } from '../../../domain/entities/settlement.entity';
import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';
import type { DecideConfirmationCommand } from './decide-confirmation.command';

export class DecideConfirmationHandler {
  constructor(
    private readonly uow: ConfirmationUnitOfWork,
    private readonly bankId: string,
    private readonly nextSettlementId: () => string,
  ) {}

  async execute({ paymentId }: DecideConfirmationCommand): Promise<'done'> {
    await this.uow.inDecisionTransaction(this.bankId, paymentId, async (context) => {
      const operation = await context.loadOperation();
      if (!operation || operation.isTerminal) return;

      const obligation = await context.lockObligation(operation.obligationId);
      const now = await context.decisionTime();
      const outcome = operation.decide(obligation, now, this.nextSettlementId);
      if (outcome.kind === 'ALREADY_TERMINAL') return;

      if (outcome.result.outcome === 'ACCEPTED') {
        if (!obligation) throw new Error('Accepted decision requires an obligation');
        // Coordinate cross-aggregate state transitions explicitly at application layer.
        obligation.markPaid();
        const settlement = Settlement.issue({
          id: outcome.result.settlementId,
          obligationId: obligation.id,
          bankId: operation.bankId,
          paymentId: operation.paymentId,
          acceptedAt: now,
        });
        await context.markObligationPaid(obligation, settlement.acceptedAt, settlement.id);
      }

      await context.finish(now, outcome.result);
    });

    return 'done';
  }
}
