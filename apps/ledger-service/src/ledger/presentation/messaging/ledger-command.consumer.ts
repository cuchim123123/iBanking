import { Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import {
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { PostCaptureJournalHandler } from '../../application/commands/post-capture-journal/post-capture-journal.handler';

@Injectable()
export class LedgerCommandConsumer {
  private readonly logger = new Logger(LedgerCommandConsumer.name);

  constructor(
    private readonly pool: Pool,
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

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Transactional Inbox Deduplication
      const inboxRes = await client.query<{ event_id: string }>(
        `INSERT INTO consumer_inbox (consumer_name, event_id, event_type, processed_at)
         VALUES ($1, $2, $3, clock_timestamp())
         ON CONFLICT (consumer_name, event_id) DO NOTHING
         RETURNING event_id`,
        ['ledger-command-consumer', envelope.commandId, envelope.commandType],
      );

      if (inboxRes.rows.length === 0) {
        this.logger.log(`Command ${envelope.commandId} already processed in ledger consumer_inbox`);
      }

      // 2. Execute domain handler
      const result = await this.postCaptureHandler.execute({
        paymentId: payload.paymentId,
        payerAccountId: payload.payerAccountId,
        amountVnd: BigInt(payload.amountVnd),
      });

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

      // 3. Append reply to Outbox
      await client.query(
        `INSERT INTO ledger_outbox_events (id, aggregate_type, aggregate_id, event_type, topic, partition_key, payload, occurred_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())`,
        [
          uuidv7(),
          'Ledger',
          result.journalId,
          replyEnvelope.replyType,
          SAGA_COMMAND_TOPICS.LEDGER_REPLIES,
          envelope.correlationId,
          JSON.stringify(replyEnvelope),
        ],
      );

      await client.query('COMMIT');
      return replyEnvelope;
    } catch (err) {
      await client.query('ROLLBACK');
      this.logger.error(
        `Error processing ledger command ${envelope.commandId}: ${(err as Error).message}`,
      );
      throw err;
    } finally {
      client.release();
    }
  }
}
