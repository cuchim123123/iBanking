import type { CallbackSourcePort } from '../../ports/dao/callback-source.dao.port';
import type { CallbackPort } from '../../ports/external/callback.port';
import type { DeliverConfirmationCallbackCommand } from './deliver-confirmation-callback.command';

export class DeliverConfirmationCallbackHandler {
  constructor(
    private readonly sources: CallbackSourcePort,
    private readonly callbacks: CallbackPort,
  ) {}

  async execute({ paymentId }: DeliverConfirmationCallbackCommand): Promise<'done'> {
    const message = await this.sources.loadPendingCallback(paymentId);
    if (!message) throw new Error('Callback work has no durable result');
    await this.callbacks.deliver(message);
    return 'done';
  }
}
