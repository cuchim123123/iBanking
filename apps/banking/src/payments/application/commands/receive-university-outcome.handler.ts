import type { Callback } from '../../../../../../packages/contracts/settlement';
import type { SettlementPort } from '../ports/settlement.ports';

export class ReceiveUniversityOutcomeHandler {
  constructor(private readonly settlement: SettlementPort) {}

  execute(callback: Callback): Promise<boolean> {
    return this.settlement.apply(callback.result, { source: 'CALLBACK', eventId: callback.eventId });
  }
}
