import { Injectable, Logger } from '@nestjs/common';
import type { SagaReplyEnvelope } from '@ibanking/contracts';
import { ProcessSagaReplyHandler } from '../../application/commands/process-saga-reply/process-saga-reply.handler';

/**
 * Thin Kafka inbound adapter for Saga replies.
 * Delegates inbox deduplication, UoW coordination, and reply handling to ProcessSagaReplyHandler.
 */
@Injectable()
export class PaymentSagaReplyConsumer {
  private readonly logger = new Logger(PaymentSagaReplyConsumer.name);

  constructor(private readonly processSagaReplyHandler: ProcessSagaReplyHandler) {}

  async handleReply(reply: SagaReplyEnvelope): Promise<boolean> {
    this.logger.debug(
      `Dispatching saga reply ${reply.replyId} (${reply.replyType}) for payment ${reply.correlationId} status ${reply.status}`,
    );
    return this.processSagaReplyHandler.execute(reply);
  }
}
