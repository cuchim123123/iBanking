import { Injectable, Logger } from '@nestjs/common';
import type { SagaCommandEnvelope, SagaReplyEnvelope } from '@ibanking/contracts';
import { ProcessAccountSagaCommandHandler } from '../../application/commands/process-saga-command/process-account-saga-command.handler';

/**
 * Thin Kafka inbound adapter for Account Saga commands.
 * Delegates inbox deduplication, UoW coordination, command routing, and outbox reply creation to the application layer.
 */
@Injectable()
export class AccountCommandConsumer {
  private readonly logger = new Logger(AccountCommandConsumer.name);

  constructor(private readonly processCommandHandler: ProcessAccountSagaCommandHandler) {}

  async handleCommand(envelope: SagaCommandEnvelope): Promise<SagaReplyEnvelope> {
    this.logger.debug(
      `Dispatching saga command ${envelope.commandId} (${envelope.commandType}) for correlation ${envelope.correlationId}`,
    );
    return this.processCommandHandler.execute(envelope);
  }
}
