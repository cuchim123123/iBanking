import type { Payment, PaymentSaga } from '../../domain';
import type { PaymentOutboxPort, TransactionHandle } from '../ports/payment.ports';
import type { ParticipantIntent, SagaCommandEncoder } from '../ports/saga-command.port';

export function prepareSagaCommand(
  encode: SagaCommandEncoder,
  payment: Payment,
  saga: PaymentSaga,
  intent: ParticipantIntent,
  now: Date,
) {
  const { commandId, event } = encode(payment, saga, intent, now);
  saga.recordDispatchedCommand(commandId, now);
  return { commandId, event };
}

export class SagaCommandDispatcher {
  constructor(
    private readonly outbox: PaymentOutboxPort,
    private readonly encode: SagaCommandEncoder,
  ) {}

  async dispatch(
    payment: Payment,
    saga: PaymentSaga,
    intent: ParticipantIntent,
    now: Date,
    tx: TransactionHandle,
  ): Promise<string> {
    const { event, commandId } = prepareSagaCommand(this.encode, payment, saga, intent, now);
    await this.outbox.append(event, tx);
    return commandId;
  }
}
