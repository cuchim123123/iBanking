import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
  ConsumerInboxEntry,
  ConsumerInboxPort,
} from '../../apps/account-service/src/account/application/ports/account.ports';
import type { AccountSettlementUnitOfWork } from '../../apps/account-service/src/account/application/ports/account-settlement.port';
import { bindAccountSettlementTransaction } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-settlement.unit-of-work';

export function accountSettlementFixture(
  uow: AccountUnitOfWorkPort,
  accounts: AccountReservationPort,
  operations: AccountOperationRepositoryPort,
  outbox: AccountOutboxPort,
  inbox?: ConsumerInboxPort,
): AccountSettlementUnitOfWork {
  const records = new Map<string, ConsumerInboxEntry>();
  const messages: Required<ConsumerInboxPort> = {
    async recordIfNew(name, id, type, tx, hash, boundHash) {
      if (inbox) {
        const inserted = await inbox.recordIfNew(name, id, type, tx, hash, boundHash);
        if (!inserted) return false;
      } else if (records.has(id)) return false;
      records.set(id, {
        eventType: type,
        payloadHash: hash ?? null,
        identityHash: boundHash ?? null,
        replyEnvelope: null,
      });
      return true;
    },
    async findEntry(name, id, tx) {
      return inbox?.findEntry ? inbox.findEntry(name, id, tx) : (records.get(id) ?? null);
    },
    async saveReplyEnvelope(name, id, reply, tx) {
      const record = records.get(id);
      if (record) record.replyEnvelope = reply;
      await inbox?.saveReplyEnvelope?.(name, id, reply, tx);
    },
  };
  return {
    transaction: (work) =>
      uow.transaction((tx) =>
        work(
          bindAccountSettlementTransaction(tx, { accounts, operations, outbox, inbox: messages }),
        ),
      ),
  };
}
