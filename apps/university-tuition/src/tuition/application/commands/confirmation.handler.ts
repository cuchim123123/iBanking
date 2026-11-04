import type { Submission } from '../../../../../../packages/contracts/settlement';
import type { CallbackPort, ConfirmationPort } from '../ports/confirmation.ports';

export class ConfirmationHandler {
  constructor(private readonly confirmations: ConfirmationPort) {}

  execute(bankId: string, paymentId: string, body: Submission, close: boolean) {
    return this.confirmations.submit(bankId, paymentId, body, close);
  }
}

export class UniversityWorkHandler {
  constructor(private readonly confirmations: ConfirmationPort, private readonly callbacks: CallbackPort) {}

  async execute(item: { payment_id: string; operation: string }): Promise<'done'> {
    if (item.operation === 'DECIDE') {
      await this.confirmations.decide(item.payment_id);
    } else {
      const message = await this.confirmations.callback(item.payment_id);
      if (!message) throw new Error('Callback work has no durable result');
      await this.callbacks.deliver(message);
    }
    return 'done';
  }
}
