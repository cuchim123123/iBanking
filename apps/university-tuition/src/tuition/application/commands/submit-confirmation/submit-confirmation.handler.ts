import type { ConfirmationPort } from '../../ports/confirmation.ports';
import type { SubmitConfirmationCommand } from './submit-confirmation.command';

export class SubmitConfirmationHandler {
  constructor(private readonly confirmations: Pick<ConfirmationPort, 'submit'>) {}

  execute({ bankId, paymentId, submission }: SubmitConfirmationCommand) {
    return this.confirmations.submit(bankId, paymentId, submission, false);
  }
}
