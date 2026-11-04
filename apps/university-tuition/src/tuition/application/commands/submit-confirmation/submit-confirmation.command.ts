import type { Submission } from '../../../../../../../packages/contracts/settlement';

export class SubmitConfirmationCommand {
  constructor(readonly bankId: string, readonly paymentId: string, readonly submission: Submission) {}
}
