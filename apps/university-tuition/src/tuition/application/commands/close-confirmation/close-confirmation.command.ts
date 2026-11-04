import type { Submission } from '../../../../../../../packages/contracts/settlement';

export class CloseConfirmationCommand {
  constructor(readonly bankId: string, readonly paymentId: string, readonly submission: Submission) {}
}
