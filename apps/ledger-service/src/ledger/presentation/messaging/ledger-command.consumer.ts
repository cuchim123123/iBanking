import { Injectable, Logger } from '@nestjs/common';
import type { SagaCommandEnvelope, SagaReplyEnvelope } from '@ibanking/contracts';
import { ProcessLedgerSagaCommandHandler } from '../../application/commands/process-ledger-command/process-ledger-saga-command.handler';

/**
 * Thin Kafka inbound adapter for Ledger Saga commands.
 * Delegates inbox deduplication, UoW coordination, and journal posting to the application layer.
 */
@Injectable()
export class LedgerCommandConsumer {
  private readonly logger = new Logger(LedgerCommandConsumer.name);

  constructor(private readonly processCommandHandler: ProcessLedgerSagaCommandHandler) {}

  async handleCommand(envelope: SagaCommandEnvelope): Promise<SagaReplyEnvelope> {
    this.logger.debug(
      `Dispatching ledger saga command ${envelope.commandId} (${envelope.commandType}) for correlation ${envelope.correlationId}`,
    );
    return this.processCommandHandler.execute(envelope);
  }
}
