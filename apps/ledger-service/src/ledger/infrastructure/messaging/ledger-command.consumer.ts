import { Injectable } from '@nestjs/common';
import type { SagaCommandEnvelope, SagaReplyEnvelope } from '@ibanking/contracts/saga-commands';
import { InboxPayloadConflictError } from '@ibanking/runtime/kafka-consumer.runner';
import {
  LedgerCommandConflict,
  ProcessLedgerSagaCommandHandler,
} from '../../application/commands/process-ledger-saga-command/process-ledger-saga-command.handler';
import { toLedgerCommand, toWireLedgerReply } from './ledger-saga-wire';

@Injectable()
export class LedgerCommandConsumer {
  constructor(private readonly handler: ProcessLedgerSagaCommandHandler) {}

  async handleCommand(
    envelope: SagaCommandEnvelope,
    key: string | undefined,
  ): Promise<SagaReplyEnvelope> {
    try {
      return toWireLedgerReply(await this.handler.execute(toLedgerCommand(envelope, key)));
    } catch (error) {
      if (error instanceof LedgerCommandConflict)
        throw new InboxPayloadConflictError(error.message);
      throw error;
    }
  }
}
