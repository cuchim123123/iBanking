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
      return work({ journals, accounts, inbox, outbox });
    });
  }
}
