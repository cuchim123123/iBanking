import type { CallbackPort, ConfirmationPort } from '../../ports/confirmation.ports';
import type { DeliverConfirmationCallbackCommand } from './deliver-confirmation-callback.command';

export class DeliverConfirmationCallbackHandler {
  constructor(private readonly confirmations: Pick<ConfirmationPort, 'callback'>, private readonly callbacks: CallbackPort) {}

  async execute({ paymentId }: DeliverConfirmationCallbackCommand): Promise<'done'> {
    const message = await this.confirmations.callback(paymentId);
    if (!message) throw new Error('Callback work has no durable result');
    await this.callbacks.deliver(message);
    return 'done';
  }
}
