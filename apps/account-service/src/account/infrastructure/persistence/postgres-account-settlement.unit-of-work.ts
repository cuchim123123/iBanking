import type {
  AccountReservationPort,
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  ConsumerInboxPort,
  TransactionHandle,
} from '../../application/ports/account.ports';
import type { Pool } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime/postgres';
import { SAGA_COMMAND_TOPICS } from '@ibanking/contracts/saga-commands';
import type {
  AccountSettlementTransaction,
  AccountSettlementUnitOfWork,
} from '../../application/ports/account-settlement.port';
import type { AccountSagaReply } from '../../application/commands/process-account-saga-command/process-account-saga-command.command';
import {
  accountCommandType,
  fromStoredAccountReply,
  toWireAccountReply,
} from '../messaging/account-saga-wire';
import { PostgresAccountRepository } from './postgres-account.repository';
import { PostgresAccountOperationRepository } from './postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from './postgres-account-outbox.repository';
import { PostgresConsumerInboxRepository } from './postgres-consumer-inbox.repository';

const consumerName = 'account-command-consumer';

export class PostgresAccountSettlementUnitOfWork implements AccountSettlementUnitOfWork {
  private readonly accounts: PostgresAccountRepository;
  private readonly operations = new PostgresAccountOperationRepository();
  private readonly outbox = new PostgresAccountOutboxRepository();
  private readonly inbox: PostgresConsumerInboxRepository;

  constructor(private readonly pool: Pool) {
    this.accounts = new PostgresAccountRepository(pool);
    this.inbox = new PostgresConsumerInboxRepository(pool);
  }

  transaction<T>(work: (tx: AccountSettlementTransaction) => Promise<T>): Promise<T> {
    return runPoolTransaction(this.pool, (client) =>
      work(
        bindAccountSettlementTransaction(client, {
          accounts: this.accounts,
          operations: this.operations,
          outbox: this.outbox,
          inbox: this.inbox,
        }),
      ),
    );
  }
}

export function bindAccountSettlementTransaction(
  client: TransactionHandle,
  {
    accounts,
    operations,
    outbox,
    inbox,
  }: {
    accounts: AccountReservationPort;
    operations: AccountOperationRepositoryPort;
    outbox: AccountOutboxPort;
    inbox: Required<ConsumerInboxPort>;
  },
): AccountSettlementTransaction {
  const publish = async (reply: AccountSagaReply): Promise<void> => {
    const wire = toWireAccountReply(reply);
    await outbox.append(
      {
        aggregateType: 'Account',
        aggregateId: reply.paymentId,
        eventType: wire.replyType,
        topic: SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES,
        partitionKey: reply.paymentId,
        payload: wire,
      },
      client,
    );
  };
  return {
    lockByAccountAndReservation: (accountId, paymentId) =>
      accounts.findByIdWithReservationForUpdate(accountId, paymentId, client),
    lockByReservation: (paymentId) => accounts.findByReservationIdForUpdate(paymentId, client),
    insertReservation: (reservation) => accounts.saveReservation(reservation, client),
    updateReservation: (reservation) => accounts.updateReservation(reservation, client),
    updateAccount: (account) => accounts.update(account, client),
    recordOperation: (operation) => operations.record(operation, client),
    appendAccountEvent: (event) => outbox.append(event, client),
    inbox: {
      claim: async (commandId, operation, fingerprint, legacyFingerprint) => {
        const eventType = accountCommandType(operation);
        const inserted = await inbox.recordIfNew(
          consumerName,
          commandId,
          eventType,
          client,
          legacyFingerprint,
          fingerprint,
        );
        if (inserted) return { kind: 'NEW' };
        const existing = await inbox.findEntry(consumerName, commandId, client);
        if (
          existing?.eventType !== eventType ||
          existing.payloadHash !== legacyFingerprint ||
          (existing.identityHash != null && existing.identityHash !== fingerprint)
        )
          return { kind: 'CONFLICT' };
        const reply = fromStoredAccountReply(existing.replyEnvelope);
        return reply
          ? { kind: 'REPLAY', reply, legacy: existing.identityHash == null }
          : { kind: 'CONFLICT' };
      },
      saveAndPublish: async (commandId, reply) => {
        await inbox.saveReplyEnvelope(consumerName, commandId, toWireAccountReply(reply), client);
        await publish(reply);
      },
      publish,
    },
  };
}
