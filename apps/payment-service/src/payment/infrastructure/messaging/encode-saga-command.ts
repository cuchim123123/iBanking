import {
  formatUtcMicrosecondIso,
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type ReserveFundsCommandPayload,
  type CaptureFundsCommandPayload,
  type ReleaseFundsCommandPayload,
  type PostJournalCommandPayload,
} from '@ibanking/contracts';
import type {
  SagaCommandEncoder,
  ParticipantIntent,
} from '../../application/ports/saga-command.port';
import type { Payment } from '../../domain';

function wireCommand(payment: Payment, intent: ParticipantIntent) {
  const paymentId = payment.id;
  const accountId = payment.accountId;
  const amountVnd = payment.amountVnd.toString();
  switch (intent.step) {
    case 'RESERVE':
      return {
        commandType: 'account.command.reserve-funds.v1',
        payload: {
          paymentId,
          accountId,
          amountVnd,
          ttlSeconds: intent.ttlSeconds,
        } satisfies ReserveFundsCommandPayload,
      } as const;
    case 'CAPTURE':
      return {
        commandType: 'account.command.capture-funds.v1',
        payload: {
          paymentId,
          amountVnd,
          operationReference: 'SAGA_CAPTURE',
        } satisfies CaptureFundsCommandPayload,
      } as const;
    case 'RELEASE':
      return {
        commandType: 'account.command.release-funds.v1',
        payload: { paymentId, reason: intent.reason } satisfies ReleaseFundsCommandPayload,
      } as const;
    case 'POST_LEDGER':
      return {
        commandType: 'ledger.command.post-journal.v1',
        payload: {
          paymentId,
          payerAccountId: accountId,
          amountVnd,
        } satisfies PostJournalCommandPayload,
      } as const;
  }
}

export const encodeSagaCommand: SagaCommandEncoder = (payment, saga, intent, now) => {
  const commandId = saga.activeCommandId ?? uuidv7();
  const ledger = intent.step === 'POST_LEDGER';
  const envelope: SagaCommandEnvelope = {
    commandId,
    correlationId: payment.id,
    sagaId: saga.id,
    sagaStep: intent.step,
    timestamp: formatUtcMicrosecondIso(now),
    ...wireCommand(payment, intent),
  };
  return {
    commandId,
    event: {
      aggregateType: 'PaymentSaga',
      aggregateId: saga.id,
      aggregateVersion: saga.version,
      payerId: payment.payerId,
      eventType: envelope.commandType,
      topic: ledger ? SAGA_COMMAND_TOPICS.LEDGER_COMMANDS : SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS,
      partitionKey: ledger ? payment.id : payment.accountId,
      correlationId: payment.id,
      payload: envelope,
    },
  };
};
