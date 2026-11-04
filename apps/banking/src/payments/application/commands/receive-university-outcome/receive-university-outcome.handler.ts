import type { SettlementPort } from '../../ports/settlement.ports';
import type { ReceiveUniversityOutcomeCommand } from './receive-university-outcome.command';

export class ReceiveUniversityOutcomeHandler {
  constructor(private readonly settlement: SettlementPort) {}

  execute({ callback }: ReceiveUniversityOutcomeCommand): Promise<boolean> {
    return this.settlement.apply(callback.result, { source: 'CALLBACK', eventId: callback.eventId });
  }
}
