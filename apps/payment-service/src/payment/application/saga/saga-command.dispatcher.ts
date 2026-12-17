import {
  formatUtcMicrosecondIso,
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type CaptureFundsCommandPayload,
  type PostJournalCommandPayload,
  type ReleaseFundsCommandPayload,
  type ReserveFundsCommandPayload,
  type SagaCommandEnvelope,
} from '@ibanking/contracts';
import { type PaymentOutboxPort, type TransactionHandle } from '../ports/payment.ports';
import type { Payment, PaymentSaga } from '../../domain';

interface CommandDescriptor {
  label: string;
  sagaStep: SagaCommandEnvelope['sagaStep'];
  commandType: SagaCommandEnvelope['commandType'];
  topic: string;
  partitionKey: string;
  payload: Record<string, unknown>;
}

export function preparePostJournal(payment: Payment, saga: PaymentSaga, now: Date) {
  const payload: PostJournalCommandPayload = {
    paymentId: payment.id,
    payerAccountId: payment.accountId,
    amountVnd: payment.amountVnd.toString(),
  };
  return prepareCommand(payment, saga, now, {
    label: 'PostJournalCommand',
    sagaStep: 'POST_LEDGER',
    commandType: 'ledger.command.post-journal.v1',
    topic: SAGA_COMMAND_TOPICS.LEDGER_COMMANDS,
    partitionKey: payment.id,
    payload: payload as unknown as Record<string, unknown>,
  });
}

function prepareCommand(payment: Payment, saga: PaymentSaga, now: Date, spec: CommandDescriptor) {
  const commandId = saga.activeCommandId ?? uuidv7();
  saga.recordDispatchedCommand(commandId, now);

  const envelope: SagaCommandEnvelope = {
    commandId,
    correlationId: payment.id,
    sagaId: saga.id,
    sagaStep: spec.sagaStep,
    commandType: spec.commandType,
    timestamp: formatUtcMicrosecondIso(now),
    payload: spec.payload,
  };

  return {
    aggregateType: 'PaymentSaga',
    aggregateId: saga.id,
    aggregateVersion: saga.version,
    payerId: payment.payerId,
    eventType: envelope.commandType,
    topic: spec.topic,
    partitionKey: spec.partitionKey,
    correlationId: payment.id,
    payload: envelope,
  };
}

export class SagaCommandDispatcher {
  private readonly logger = {
    debug: (msg: string) => console.debug(`[SagaCommandDispatcher] ${msg}`),
  };

  constructor(private readonly outbox: PaymentOutboxPort) {}

  async dispatchReserveFunds(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
    ttlSeconds: number = 900,
  ): Promise<string> {
    const payload: ReserveFundsCommandPayload = {
      accountId: payment.accountId,
      paymentId: payment.id,
      amountVnd: payment.amountVnd.toString(),
      ttlSeconds,
    };
    return this.dispatch(payment, saga, tx, {
      label: 'ReserveFundsCommand',
      sagaStep: 'RESERVE',
      commandType: 'account.command.reserve-funds.v1',
      topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
      partitionKey: payment.accountId,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  async dispatchCaptureFunds(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
  ): Promise<string> {
    const payload: CaptureFundsCommandPayload = {
      paymentId: payment.id,
      amountVnd: payment.amountVnd.toString(),
      operationReference: 'SAGA_CAPTURE',
    };
    return this.dispatch(payment, saga, tx, {
      label: 'CaptureFundsCommand',
      sagaStep: 'CAPTURE',
      commandType: 'account.command.capture-funds.v1',
      topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
      partitionKey: payment.accountId,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  async dispatchReleaseFunds(
    payment: Payment,
    saga: PaymentSaga,
    reason: string,
    tx: TransactionHandle,
  ): Promise<string> {
    const payload: ReleaseFundsCommandPayload = {
      paymentId: payment.id,
      reason,
    };
    return this.dispatch(payment, saga, tx, {
      label: 'ReleaseFundsCommand',
      sagaStep: 'RELEASE',
      commandType: 'account.command.release-funds.v1',
      topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
      partitionKey: payment.accountId,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  async dispatchPostJournal(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
  ): Promise<string> {
    const event = preparePostJournal(payment, saga, new Date());
    await this.outbox.append(event, tx);
    return event.payload.commandId;
  }

  private async dispatch(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
    spec: CommandDescriptor,
  ): Promise<string> {
    const event = prepareCommand(payment, saga, new Date(), spec);
    await this.outbox.append(event, tx);
    const { commandId } = event.payload;

    this.logger.debug(
      `Dispatched ${spec.label} ${commandId} for payment ${payment.id} to ${spec.topic}`,
    );
    return commandId;
  }
}
