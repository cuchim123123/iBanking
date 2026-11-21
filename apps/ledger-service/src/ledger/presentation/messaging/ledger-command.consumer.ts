import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  formatUtcMicrosecondIso,
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { computeInboxPayloadHash, InboxPayloadConflictError } from '@ibanking/runtime';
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
    const payloadHash = computeInboxPayloadHash(envelope.payload);

    return this.uow.executeInTransaction(async ({ journals, accounts, inbox, outbox }) => {
      // 1. Transactional Inbox Deduplication with Cached-Reply Replay
      const isNew = inbox.findEntry
        ? await inbox.recordIfNew(
            'ledger-command-consumer',
            envelope.commandId,
            envelope.commandType,
            payloadHash,
          )
        : await inbox.recordIfNew(
            'ledger-command-consumer',
            envelope.commandId,
            envelope.commandType,
          );

      if (!isNew) {
        const existing = await inbox.findEntry?.('ledger-command-consumer', envelope.commandId);
        if (existing?.payloadHash && existing.payloadHash !== payloadHash) {
          throw new InboxPayloadConflictError(
            `Conflicting payload hash for duplicate ledger command ${envelope.commandId}`,
          );
        }
        if (existing?.replyEnvelope) {
          const cachedReply = existing.replyEnvelope as SagaReplyEnvelope;
          this.logger.log(
            `Command ${envelope.commandId} already processed in ledger consumer_inbox, replaying cached reply ${cachedReply.replyId}`,
          );
          await outbox.append({
            aggregateType: 'Ledger',
            aggregateId: String(
              (cachedReply.payload as { journalId?: string }).journalId ?? envelope.correlationId,
            ),
            eventType: cachedReply.replyType,
            topic: SAGA_COMMAND_TOPICS.LEDGER_REPLIES,
            partitionKey: envelope.correlationId,
            payload: cachedReply,
          });
          return cachedReply;
        }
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
        code: 'COMMITTED',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: {
          result: 'COMMITTED',
          journalId: result.journalId,
          alreadyPosted: result.alreadyPosted,
          postedAtIso: result.postedAtIso,
        },
      };

      // 3. Cache reply in consumer_inbox and append to Outbox
      await inbox.saveReplyEnvelope?.('ledger-command-consumer', envelope.commandId, replyEnvelope);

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
