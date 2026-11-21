import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import {
  LEDGER_UOW_PORT,
  type LedgerUnitOfWorkPort,
} from '../../application/ports/ledger-unit-of-work.port';
import { PostCaptureJournalHandler } from '../../application/commands/post-capture-journal/post-capture-journal.handler';

@Injectable()
export class LedgerCommandConsumer {
  private readonly logger = new Logger(LedgerCommandConsumer.name);

  constructor(
    @Inject(LEDGER_UOW_PORT)
    private readonly uow: LedgerUnitOfWorkPort,
    private readonly postCaptureHandler: PostCaptureJournalHandler,
  ) {}

  async handleCommand(envelope: SagaCommandEnvelope): Promise<SagaReplyEnvelope> {
    this.logger.debug(
      `Handling ledger saga command ${envelope.commandId} (${envelope.commandType}) for correlation ${envelope.correlationId}`,
    );

    if (envelope.commandType !== 'ledger.command.post-journal.v1') {
      throw new Error(`Unsupported ledger command type: ${envelope.commandType}`);
    }

    const payload = envelope.payload as {
      paymentId: string;
      payerAccountId: string;
      amountVnd: string;
    };

    return this.uow.executeInTransaction(async ({ journals, accounts, inbox, outbox }) => {
      // 1. Transactional Inbox Deduplication via dedicated port
      const isNew = await inbox.recordIfNew(
        'ledger-command-consumer',
        envelope.commandId,
        envelope.commandType,
      );

      if (!isNew) {
        this.logger.log(`Command ${envelope.commandId} already processed in ledger consumer_inbox`);
      }

      // 2. Execute domain handler within this exact transaction
      const result = await this.postCaptureHandler.execute(
        {
          paymentId: payload.paymentId,
          payerAccountId: payload.payerAccountId,
          amountVnd: BigInt(payload.amountVnd),
        },
        { journals, accounts },
      );

      const replyEnvelope: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: envelope.commandId,
        correlationId: envelope.correlationId,
        sagaId: envelope.sagaId,
        sagaStep: 'POST_LEDGER',
        replyType: 'ledger.reply.post-journal.v1',
        status: 'SUCCESS',
        timestamp: new Date().toISOString(),
        payload: {
          result: 'COMMITTED',
          journalId: result.journalId,
          alreadyPosted: result.alreadyPosted,
          postedAtIso: result.postedAtIso,
        },
      };

      // 3. Append reply to Outbox via dedicated port
      await outbox.append({
        aggregateType: 'Ledger',
        aggregateId: result.journalId,
        eventType: replyEnvelope.replyType,
        topic: SAGA_COMMAND_TOPICS.LEDGER_REPLIES,
        partitionKey: envelope.correlationId,
        payload: replyEnvelope,
      });

      return replyEnvelope;
    });
  }
}
