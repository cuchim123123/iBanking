import {
  formatUtcMicrosecondIso,
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { computeInboxPayloadHash, InboxPayloadConflictError } from '@ibanking/runtime';
import type { LedgerUnitOfWorkPort } from '../../ports/ledger-unit-of-work.port';
import type { PostCaptureJournalHandler } from '../post-capture-journal/post-capture-journal.handler';

const LEDGER_CONSUMER_NAME = 'ledger-command-consumer';

/**
 * Application coordinator for inbound Ledger Saga commands.
 * Owns UoW lifecycle, transactional inbox deduplication, cached-reply outbox replay,
 * and atomic journal + outbox reply persistence.
 */
export class ProcessLedgerSagaCommandHandler {
  constructor(
    private readonly uow: LedgerUnitOfWorkPort,
    private readonly postCaptureHandler: PostCaptureJournalHandler,
  ) {}

  async execute(envelope: SagaCommandEnvelope): Promise<SagaReplyEnvelope> {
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
      const isNew = inbox.findEntry
        ? await inbox.recordIfNew(
            LEDGER_CONSUMER_NAME,
            envelope.commandId,
            envelope.commandType,
            payloadHash,
          )
        : await inbox.recordIfNew(LEDGER_CONSUMER_NAME, envelope.commandId, envelope.commandType);

      if (!isNew) {
        const existing = await inbox.findEntry?.(LEDGER_CONSUMER_NAME, envelope.commandId);
        if (existing?.payloadHash && existing.payloadHash !== payloadHash) {
          throw new InboxPayloadConflictError(
            `Conflicting payload hash for duplicate ledger command ${envelope.commandId}`,
          );
        }
        if (existing?.replyEnvelope) {
          const cachedReply = existing.replyEnvelope as SagaReplyEnvelope;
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

      const cmd = {
        paymentId: payload.paymentId,
        payerAccountId: payload.payerAccountId,
        amountVnd: BigInt(payload.amountVnd),
      };
      const result =
        typeof this.postCaptureHandler.executeWithinTransaction === 'function'
          ? await this.postCaptureHandler.executeWithinTransaction(cmd, { journals, accounts })
          : await (
              this.postCaptureHandler as {
                execute(
                  c: typeof cmd,
                  repos?: { journals: typeof journals; accounts: typeof accounts },
                ): ReturnType<PostCaptureJournalHandler['execute']>;
              }
            ).execute(cmd, { journals, accounts });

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

      await inbox.saveReplyEnvelope?.(LEDGER_CONSUMER_NAME, envelope.commandId, replyEnvelope);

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
