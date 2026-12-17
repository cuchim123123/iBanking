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
  AccountSagaReply,
  ProcessAccountSagaCommand,
} from '../../application/commands/process-account-saga-command/process-account-saga-command.command';

const accountCommandTypes = {
  RESERVE: 'account.command.reserve-funds.v1',
  CAPTURE: 'account.command.capture-funds.v1',
  RELEASE: 'account.command.release-funds.v1',
} as const;

export function accountCommandType(operation: AccountSagaReply['operation']): string {
  return accountCommandTypes[operation];
}

export function toAccountCommand(
  wire: SagaCommandEnvelope,
  key: string | undefined,
): ProcessAccountSagaCommand {
  const result = sagaCommandEnvelopeSchema.safeParse(wire);
  if (!result.success || !key)
    throw new InboxPayloadConflictError('Invalid Account command identity');
  const command = result.data;
  const accountId = key.toLowerCase();
  const identity = {
    commandId: command.commandId,
    paymentId: command.correlationId,
    accountId,
    fingerprint: computeInboxPayloadHash([
      command.commandType,
      command.correlationId,
      command.sagaId,
      accountId,
      wire.payload,
    ]),
    legacyFingerprint: computeInboxPayloadHash(wire.payload),
  };
  if (
    command.payload.identity &&
    command.payload.identity.payerAccountId.toLowerCase() !== accountId
  ) {
    throw new InboxPayloadConflictError(
      'Account command partition key disagrees with bound identity',
    );
  }
  switch (command.commandType) {
    case 'account.command.reserve-funds.v1':
      if (command.payload.accountId.toLowerCase() !== accountId)
        throw new InboxPayloadConflictError('Reserve account disagrees with partition key');
      return {
        ...identity,
        operation: 'RESERVE',
        amountVnd: command.payload.amountVnd,
        ttlSeconds: command.payload.ttlSeconds ?? 900,
      };
    case 'account.command.capture-funds.v1':
      return { ...identity, operation: 'CAPTURE', amountVnd: command.payload.amountVnd };
    case 'account.command.release-funds.v1':
      return {
        ...identity,
        operation: 'RELEASE',
        reason: command.payload.reason,
        amountVnd: command.payload.identity?.amountVnd,
      };
    default:
      throw new InboxPayloadConflictError('Unexpected command type on Account topic');
  }
}

export function toWireAccountReply(reply: AccountSagaReply): SagaReplyEnvelope {
  const base = {
    replyId: reply.replyId,
    commandId: reply.commandId,
    correlationId: reply.paymentId,
    sagaId: reply.paymentId,
    code: reply.result,
    timestamp: reply.recordedAt.replace(/\.(\d{3})Z$/, (_, ms) => '.' + ms + '000Z'),
  };
  switch (reply.operation) {
    case 'RESERVE':
      return {
        ...base,
        sagaStep: 'RESERVE',
        replyType: 'account.reply.reserve-funds.v1',
        status:
          reply.result === 'SUCCESS' || reply.result === 'ALREADY_RESERVED' ? 'SUCCESS' : 'FAILED',
        payload: {
          result: reply.result,
          reservationId: reply.reservationId,
          resultingAvailableVnd: reply.resultingAvailableVnd.toString(),
        },
      };
    case 'CAPTURE':
      return {
        ...base,
        sagaStep: 'CAPTURE',
        replyType: 'account.reply.capture-funds.v1',
        status:
          reply.result === 'SUCCESS' || reply.result === 'ALREADY_CAPTURED' ? 'SUCCESS' : 'FAILED',
        payload: {
          result: reply.result,
          capturedAmountVnd: reply.capturedAmountVnd.toString(),
          capturedAtIso: reply.capturedAtIso,
        },
      };
    case 'RELEASE':
      return {
        ...base,
        sagaStep: 'RELEASE',
        replyType: 'account.reply.release-funds.v1',
        status:
          reply.result === 'SUCCESS' || reply.result === 'ALREADY_RELEASED'
            ? 'SUCCESS'
            : reply.result === 'RESERVATION_NOT_FOUND'
              ? 'REJECTED'
              : 'FAILED',
        payload: { result: reply.result, releasedAtIso: reply.releasedAtIso },
      };
  }
}

export function fromStoredAccountReply(raw: unknown): AccountSagaReply | null {
  const parsed = sagaReplyEnvelopeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const reply = parsed.data;
  const base = {
    replyId: reply.replyId,
    commandId: reply.commandId,
    paymentId: reply.correlationId,
    recordedAt: reply.timestamp,
  };
  switch (reply.replyType) {
    case 'account.reply.reserve-funds.v1':
      return {
        ...base,
        operation: 'RESERVE',
        result: reply.payload.result,
        reservationId: reply.payload.reservationId,
        resultingAvailableVnd: BigInt(reply.payload.resultingAvailableVnd),
      };
    case 'account.reply.capture-funds.v1':
      return {
        ...base,
        operation: 'CAPTURE',
        result: reply.payload.result,
        capturedAmountVnd: BigInt(reply.payload.capturedAmountVnd),
        capturedAtIso: reply.payload.capturedAtIso,
      };
    case 'account.reply.release-funds.v1':
      return {
        ...base,
        operation: 'RELEASE',
        result: reply.payload.result,
        releasedAtIso: reply.payload.releasedAtIso,
      };
    default:
      return null;
  }
}
