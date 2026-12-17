import { Injectable } from '@nestjs/common';
import { SAGA_COMMAND_TOPICS, type ValidatedSagaReplyEnvelope } from '@ibanking/contracts';
import {
  computeInboxPayloadHash,
  InboxPayloadConflictError,
  type TransactionalKafkaConsumerContext,
} from '@ibanking/runtime/kafka-consumer.runner';
import { ProcessSagaReplyHandler } from '../../application/commands/process-saga-reply/process-saga-reply.handler';
import { ProcessSagaReplyCommand } from '../../application/commands/process-saga-reply/process-saga-reply.command';
import type { ParticipantReply } from '../../domain/participant-evidence';

function toParticipantReply(message: ValidatedSagaReplyEnvelope): ParticipantReply {
  const identity = {
    replyId: message.replyId,
    sagaId: message.sagaId,
    paymentId: message.correlationId,
    commandId: message.commandId,
  };
  if (message.status !== 'SUCCESS') {
    return { ...identity, outcome: 'FAILED', step: message.sagaStep, code: message.payload.result };
  }
  const assertion = message.payload.proof ? { assertedProof: message.payload.proof } : {};
  switch (message.sagaStep) {
    case 'RESERVE':
      return {
        ...identity,
        ...assertion,
        outcome: 'SUCCESS',
        step: 'RESERVE',
        reservationId: message.payload.reservationId,
      };
    case 'CAPTURE':
      return {
        ...identity,
        ...assertion,
        outcome: 'SUCCESS',
        step: 'CAPTURE',
        capturedAmountVnd: message.payload.capturedAmountVnd,
      };
    case 'RELEASE':
      return { ...identity, ...assertion, outcome: 'SUCCESS', step: 'RELEASE' };
    case 'POST_LEDGER':
      return {
        ...identity,
        ...assertion,
        outcome: 'SUCCESS',
        step: 'POST_LEDGER',
        journalId: message.payload.journalId,
      };
  }
}

@Injectable()
export class PaymentSagaReplyConsumer {
  constructor(private readonly handler: ProcessSagaReplyHandler) {}

  handleReply(
    message: ValidatedSagaReplyEnvelope,
    source: Pick<TransactionalKafkaConsumerContext, 'key' | 'topic'>,
  ): Promise<boolean> {
    const topic =
      message.sagaStep === 'POST_LEDGER'
        ? SAGA_COMMAND_TOPICS.LEDGER_REPLIES
        : SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES;
    if (source.topic !== topic || source.key !== message.correlationId) {
      throw new InboxPayloadConflictError(
        'Participant reply routing does not match topic and payment identity',
      );
    }
    return this.handler.execute(
      new ProcessSagaReplyCommand(toParticipantReply(message), computeInboxPayloadHash(message)),
    );
  }
}
