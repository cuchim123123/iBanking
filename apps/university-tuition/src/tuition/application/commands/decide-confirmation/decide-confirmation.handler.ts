import type { ConfirmationPort } from '../../ports/confirmation.ports';
import type { DecideConfirmationCommand } from './decide-confirmation.command';

export class DecideConfirmationHandler {
  constructor(private readonly confirmations: Pick<ConfirmationPort, 'decide'>) {}

  async execute({ paymentId }: DecideConfirmationCommand): Promise<'done'> {
    await this.confirmations.decide(paymentId);
    return 'done';
  }
}
