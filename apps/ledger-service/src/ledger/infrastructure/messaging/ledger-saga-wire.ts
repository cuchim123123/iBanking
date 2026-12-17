import {
  sagaCommandEnvelopeSchema,
  sagaReplyEnvelopeSchema,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts/saga-commands';
import {
  computeInboxPayloadHash,
  InboxPayloadConflictError,
} from '@ibanking/runtime/kafka-consumer.runner';
import type {
  LedgerSagaReply,
  ProcessLedgerSagaCommand,
} from '../../application/commands/process-ledger-saga-command/process-ledger-saga-command.command';

export function toLedgerCommand(
  wire: SagaCommandEnvelope,
  key: string | undefined,
): ProcessLedgerSagaCommand {
  const result = sagaCommandEnvelopeSchema.safeParse(wire);
  if (
    !result.success ||
    result.data.commandType !== 'ledger.command.post-journal.v1' ||
    key?.toLowerCase() !== result.data.correlationId
  ) {
    throw new InboxPayloadConflictError(
      'Ledger command type or partition key does not match the payment',
    );
  }
  const { commandId, correlationId, sagaId, commandType, payload } = result.data;
  return {
    commandId,
    paymentId: correlationId,
    payerAccountId: payload.payerAccountId.toLowerCase(),
    amountVnd: BigInt(payload.amountVnd),
    fingerprint: computeInboxPayloadHash([
      commandType,
      correlationId,
      sagaId,
      correlationId,
      wire.payload,
    ]),
    legacyFingerprint: computeInboxPayloadHash(wire.payload),
  };
}

export function toWireLedgerReply(reply: LedgerSagaReply): SagaReplyEnvelope {
  return {
    replyId: reply.replyId,
    commandId: reply.commandId,
    correlationId: reply.paymentId,
    sagaId: reply.paymentId,
    sagaStep: 'POST_LEDGER',
    replyType: 'ledger.reply.post-journal.v1',
    status: 'SUCCESS',
    code: 'COMMITTED',
    timestamp: reply.recordedAt.replace(/\.(\d{3})Z$/, (_, ms) => '.' + ms + '000Z'),
    payload: {
      result: 'COMMITTED',
      journalId: reply.journalId,
      alreadyPosted: reply.alreadyPosted,
      postedAtIso: reply.postedAtIso,
    },
  };
}

export function fromStoredLedgerReply(raw: unknown): LedgerSagaReply | null {
  const result = sagaReplyEnvelopeSchema.safeParse(raw);
  if (
    !result.success ||
    result.data.replyType !== 'ledger.reply.post-journal.v1' ||
    result.data.status !== 'SUCCESS'
  )
    return null;
  const reply = result.data;
  return {
    replyId: reply.replyId,
    commandId: reply.commandId,
    paymentId: reply.correlationId,
    recordedAt: reply.timestamp,
    journalId: reply.payload.journalId,
    alreadyPosted: reply.payload.alreadyPosted ?? false,
    postedAtIso: reply.payload.postedAtIso,
  };
}
