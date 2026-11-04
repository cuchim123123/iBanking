import type { ConfirmationPort } from '../../ports/confirmation.ports';
import type { CloseConfirmationCommand } from './close-confirmation.command';

export class CloseConfirmationHandler {
  constructor(private readonly confirmations: Pick<ConfirmationPort, 'submit'>) {}

  execute({ bankId, paymentId, submission }: CloseConfirmationCommand) {
    return this.confirmations.submit(bankId, paymentId, submission, true);
  }
}
