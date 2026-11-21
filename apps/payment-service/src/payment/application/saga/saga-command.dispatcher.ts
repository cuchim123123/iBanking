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

export class SagaCommandDispatcher {
  private readonly logger = {
    debug: (msg: string) => console.debug(`[SagaCommandDispatcher] ${msg}`),
    log: (msg: string) => console.info(`[SagaCommandDispatcher] ${msg}`),
    warn: (msg: string) => console.warn(`[SagaCommandDispatcher] ${msg}`),
    error: (msg: string) => console.error(`[SagaCommandDispatcher] ${msg}`),
  };

  constructor(private readonly outbox: PaymentOutboxPort) {}

  async dispatchReserveFunds(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
    ttlSeconds: number = 900,
  ): Promise<string> {
    const commandId = saga.activeCommandId ?? uuidv7();
    const now = new Date();
    saga.recordDispatchedCommand(commandId, now);
    const payload: ReserveFundsCommandPayload = {
      accountId: payment.accountId,
      paymentId: payment.id,
      amountVnd: payment.amountVnd.toString(),
      ttlSeconds,
    };

    const envelope: SagaCommandEnvelope = {
      commandId,
      correlationId: payment.id,
      sagaId: saga.id,
      sagaStep: 'RESERVE',
      commandType: 'account.command.reserve-funds.v1',
      timestamp: formatUtcMicrosecondIso(now),
      payload: payload as unknown as Record<string, unknown>,
    };

    await this.outbox.append(
      {
        aggregateType: 'PaymentSaga',
        aggregateId: saga.id,
        aggregateVersion: saga.version,
        payerId: payment.payerId,
        eventType: envelope.commandType,
        topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
        partitionKey: payment.accountId,
        correlationId: payment.id,
        payload: envelope,
      },
      tx,
    );

    this.logger.debug(
      `Dispatched ReserveFundsCommand ${commandId} for payment ${payment.id} to ${SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS}`,
    );
    return commandId;
  }

  async dispatchCaptureFunds(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
  ): Promise<string> {
    const commandId = saga.activeCommandId ?? uuidv7();
    const now = new Date();
    saga.recordDispatchedCommand(commandId, now);
    const payload: CaptureFundsCommandPayload = {
      paymentId: payment.id,
      amountVnd: payment.amountVnd.toString(),
      operationReference: 'SAGA_CAPTURE',
    };

    const envelope: SagaCommandEnvelope = {
      commandId,
      correlationId: payment.id,
      sagaId: saga.id,
      sagaStep: 'CAPTURE',
      commandType: 'account.command.capture-funds.v1',
      timestamp: formatUtcMicrosecondIso(now),
      payload: payload as unknown as Record<string, unknown>,
    };

    await this.outbox.append(
      {
        aggregateType: 'PaymentSaga',
        aggregateId: saga.id,
        aggregateVersion: saga.version,
        payerId: payment.payerId,
        eventType: envelope.commandType,
        topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
        partitionKey: payment.accountId,
        correlationId: payment.id,
        payload: envelope,
      },
      tx,
    );

    this.logger.debug(
      `Dispatched CaptureFundsCommand ${commandId} for payment ${payment.id} to ${SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS}`,
    );
    return commandId;
  }

  async dispatchReleaseFunds(
    payment: Payment,
    saga: PaymentSaga,
    reason: string,
    tx: TransactionHandle,
  ): Promise<string> {
    const commandId = saga.activeCommandId ?? uuidv7();
    const now = new Date();
    saga.recordDispatchedCommand(commandId, now);
    const payload: ReleaseFundsCommandPayload = {
      paymentId: payment.id,
      reason,
    };

    const envelope: SagaCommandEnvelope = {
      commandId,
      correlationId: payment.id,
      sagaId: saga.id,
      sagaStep: 'RELEASE',
      commandType: 'account.command.release-funds.v1',
      timestamp: formatUtcMicrosecondIso(now),
      payload: payload as unknown as Record<string, unknown>,
    };

    await this.outbox.append(
      {
        aggregateType: 'PaymentSaga',
        aggregateId: saga.id,
        aggregateVersion: saga.version,
        payerId: payment.payerId,
        eventType: envelope.commandType,
        topic: SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
        partitionKey: payment.accountId,
        correlationId: payment.id,
        payload: envelope,
      },
      tx,
    );

    this.logger.debug(
      `Dispatched ReleaseFundsCommand ${commandId} for payment ${payment.id} to ${SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS}`,
    );
    return commandId;
  }

  async dispatchPostJournal(
    payment: Payment,
    saga: PaymentSaga,
    tx: TransactionHandle,
  ): Promise<string> {
    const commandId = saga.activeCommandId ?? uuidv7();
    const now = new Date();
    saga.recordDispatchedCommand(commandId, now);
    const payload: PostJournalCommandPayload = {
      paymentId: payment.id,
      payerAccountId: payment.accountId,
      amountVnd: payment.amountVnd.toString(),
    };

    const envelope: SagaCommandEnvelope = {
      commandId,
      correlationId: payment.id,
      sagaId: saga.id,
      sagaStep: 'POST_LEDGER',
      commandType: 'ledger.command.post-journal.v1',
      timestamp: formatUtcMicrosecondIso(now),
      payload: payload as unknown as Record<string, unknown>,
    };

    await this.outbox.append(
      {
        aggregateType: 'PaymentSaga',
        aggregateId: saga.id,
        aggregateVersion: saga.version,
        payerId: payment.payerId,
        eventType: envelope.commandType,
        topic: SAGA_COMMAND_TOPICS.LEDGER_COMMANDS,
        partitionKey: payment.id,
        correlationId: payment.id,
        payload: envelope,
      },
      tx,
    );

    this.logger.debug(
      `Dispatched PostJournalCommand ${commandId} for payment ${payment.id} to ${SAGA_COMMAND_TOPICS.LEDGER_COMMANDS}`,
    );
    return commandId;
  }
}
