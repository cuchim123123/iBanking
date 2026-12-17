import { SAGA_COMMAND_TOPICS } from '@ibanking/contracts/saga-commands';
import { fromStoredLedgerReply, toWireLedgerReply } from '../messaging/ledger-saga-wire';
import type { LedgerSagaInbox } from '../../application/ports/ledger-unit-of-work.port';
import type { ConsumerInboxPort } from '../../application/ports/consumer-inbox.port';
import type { LedgerOutboxPort } from '../../application/ports/ledger-outbox.port';
import type { LedgerSagaReply } from '../../application/commands/process-ledger-saga-command/process-ledger-saga-command.command';
import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
import type {
  LedgerUnitOfWorkPort,
  LedgerUnitOfWorkRepositories,
} from '../../application/ports/ledger-unit-of-work.port';
import { PostgresJournalRepository } from './postgres-journal.repository';
import { PostgresLedgerAccountRepository } from './postgres-ledger-account.repository';
import { PostgresConsumerInboxRepository } from './postgres-consumer-inbox.repository';
import { PostgresLedgerOutboxRepository } from './postgres-ledger-outbox.repository';

@Injectable()
export class PostgresLedgerUnitOfWork implements LedgerUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async executeInTransaction<T>(
    work: (repos: LedgerUnitOfWorkRepositories) => Promise<T>,
  ): Promise<T> {
    return runPoolTransaction(this.pool, async (client) => {
      const journals = new PostgresJournalRepository(client);
      const accounts = new PostgresLedgerAccountRepository(client);
      const inbox = new PostgresConsumerInboxRepository(client);
      const outbox = new PostgresLedgerOutboxRepository(client);
      return work({ journals, accounts, inbox: bindLedgerSagaInbox(inbox, outbox) });
    });
  }
}

const consumer = 'ledger-command-consumer';
const commandType = 'ledger.command.post-journal.v1';

export function bindLedgerSagaInbox(
  inbox: ConsumerInboxPort,
  outbox: LedgerOutboxPort,
): LedgerSagaInbox {
  const publish = async (reply: LedgerSagaReply): Promise<void> => {
    const wire = toWireLedgerReply(reply);
    await outbox.append({
      aggregateType: 'Ledger',
      aggregateId: reply.journalId,
      eventType: wire.replyType,
      topic: SAGA_COMMAND_TOPICS.LEDGER_REPLIES,
      partitionKey: reply.paymentId,
      payload: wire,
    });
  };
  return {
    claim: async (commandId, fingerprint, legacyFingerprint) => {
      if (await inbox.recordIfNew(consumer, commandId, commandType, legacyFingerprint, fingerprint))
        return { kind: 'NEW' };
      const existing = await inbox.findEntry(consumer, commandId);
      if (
        existing?.eventType !== commandType ||
        existing.payloadHash !== legacyFingerprint ||
        (existing.identityHash != null && existing.identityHash !== fingerprint)
      )
        return { kind: 'CONFLICT' };
      const reply = fromStoredLedgerReply(existing.replyEnvelope);
      return reply
        ? { kind: 'REPLAY', reply, legacy: existing.identityHash == null }
        : { kind: 'CONFLICT' };
    },
    saveAndPublish: async (commandId, reply) => {
      await inbox.saveReplyEnvelope(consumer, commandId, toWireLedgerReply(reply));
      await publish(reply);
    },
    publish,
  };
}
