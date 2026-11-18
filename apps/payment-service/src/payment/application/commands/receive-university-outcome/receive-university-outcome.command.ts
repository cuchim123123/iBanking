import type { Callback } from '@ibanking/contracts/settlement';

export class ReceiveUniversityOutcomeCommand {
  constructor(public readonly callback: Callback) {}
}
