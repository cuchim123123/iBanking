import type { Callback } from '../../../../../../../packages/contracts/settlement';

export class ReceiveUniversityOutcomeCommand {
  constructor(readonly callback: Callback) {}
}
