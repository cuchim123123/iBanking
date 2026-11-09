import type { Callback } from '@ibanking/contracts/settlement';

export class ReceiveUniversityOutcomeCommand {
  constructor(readonly callback: Callback) {}
}
