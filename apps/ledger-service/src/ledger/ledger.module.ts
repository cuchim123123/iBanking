import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { SERVICE_CONFIG, type LedgerConfig } from '@ibanking/runtime/config';
import { JOURNAL_REPOSITORY_PORT } from './application/ports/journal.repository.port';
import { LEDGER_ACCOUNT_REPOSITORY_PORT } from './application/ports/ledger-account.repository.port';
import { LEDGER_UOW_PORT } from './application/ports/ledger-unit-of-work.port';
import { PostCaptureJournalHandler } from './application/commands/post-capture-journal/post-capture-journal.handler';
import { GetJournalHandler } from './application/queries/get-journal/get-journal.handler';
import { PostgresJournalRepository } from './infrastructure/persistence/postgres-journal.repository';
import { PostgresLedgerAccountRepository } from './infrastructure/persistence/postgres-ledger-account.repository';
import { PostgresLedgerUnitOfWork } from './infrastructure/persistence/postgres-ledger.unit-of-work';
import { LedgerGrpcController } from './presentation/grpc/ledger-grpc.controller';
import { LedgerCommandConsumer } from './presentation/messaging/ledger-command.consumer';

export interface LedgerModuleOptions {
  pool: Pool;
  config?: LedgerConfig;
}

@Module({})
export class LedgerModule {
  static register(options: LedgerModuleOptions): DynamicModule {
    return {
      module: LedgerModule,
      providers: [
        {
          provide: Pool,
          useValue: options.pool,
        },
        ...(options.config
          ? [
              {
                provide: SERVICE_CONFIG,
                useValue: options.config,
              },
            ]
          : []),
        {
          provide: LEDGER_UOW_PORT,
          useFactory: () => new PostgresLedgerUnitOfWork(options.pool),
        },
        {
          provide: JOURNAL_REPOSITORY_PORT,
          useFactory: () => new PostgresJournalRepository(options.pool),
        },
        {
          provide: LEDGER_ACCOUNT_REPOSITORY_PORT,
          useFactory: () => new PostgresLedgerAccountRepository(options.pool),
        },
        PostCaptureJournalHandler,
        GetJournalHandler,
        LedgerGrpcController,
        LedgerCommandConsumer,
      ],
      exports: [
        LedgerCommandConsumer,
        PostCaptureJournalHandler,
        GetJournalHandler,
        LedgerGrpcController,
      ],
    };
  }
}
