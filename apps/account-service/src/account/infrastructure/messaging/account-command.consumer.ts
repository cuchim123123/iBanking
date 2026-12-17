import { Injectable } from '@nestjs/common';
import type { SagaCommandEnvelope, SagaReplyEnvelope } from '@ibanking/contracts/saga-commands';
import { InboxPayloadConflictError } from '@ibanking/runtime/kafka-consumer.runner';
import {
  AccountSagaIdentityConflict,
  ProcessAccountSagaCommandHandler,
} from '../../application/commands/process-account-saga-command/process-account-saga-command.handler';
import { toAccountCommand, toWireAccountReply } from './account-saga-wire';

@Injectable()
export class AccountCommandConsumer {
  constructor(private readonly processCommandHandler: ProcessAccountSagaCommandHandler) {}

  async handleCommand(
    envelope: SagaCommandEnvelope,
    key: string | undefined,
  ): Promise<SagaReplyEnvelope> {
    try {
      return toWireAccountReply(
        await this.processCommandHandler.execute(toAccountCommand(envelope, key)),
      );
    } catch (error) {
      if (error instanceof AccountSagaIdentityConflict)
        throw new InboxPayloadConflictError(error.message);
      throw error;
    }
  }
}
