import { uuidv7 } from '@ibanking/contracts/uuid';
import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { SERVICE_CONFIG, type LedgerConfig } from '@ibanking/runtime/config';
import {
  LEDGER_UOW_PORT,
  type LedgerUnitOfWorkPort,
} from './application/ports/ledger-unit-of-work.port';
import { JOURNAL_READ_PORT, type JournalReadPort } from './application/ports/journal-read.port';
import { PostCaptureJournalHandler } from './application/commands/post-capture-journal/post-capture-journal.handler';
import { ProcessLedgerSagaCommandHandler } from './application/commands/process-ledger-saga-command/process-ledger-saga-command.handler';
import { GetJournalHandler } from './application/queries/get-journal/get-journal.handler';
import { PostgresJournalDao } from './infrastructure/persistence/postgres-journal.dao';
import { PostgresLedgerUnitOfWork } from './infrastructure/persistence/postgres-ledger.unit-of-work';
import { LedgerGrpcController } from './presentation/grpc/ledger-grpc.controller';
import { LedgerCommandConsumer } from './infrastructure/messaging/ledger-command.consumer';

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
          provide: JOURNAL_READ_PORT,
          useFactory: () => new PostgresJournalDao(options.pool),
        },
        {
          provide: PostCaptureJournalHandler,
          useFactory: (uow: LedgerUnitOfWorkPort) =>
            new PostCaptureJournalHandler(uow, uuidv7, () => new Date()),
          inject: [LEDGER_UOW_PORT],
        },
        {
          provide: ProcessLedgerSagaCommandHandler,
          useFactory: (uow: LedgerUnitOfWorkPort) =>
            new ProcessLedgerSagaCommandHandler(uow, uuidv7, () => new Date()),
          inject: [LEDGER_UOW_PORT],
        },
        {
          provide: GetJournalHandler,
          useFactory: (journals: JournalReadPort) => new GetJournalHandler(journals),
          inject: [JOURNAL_READ_PORT],
        },
        LedgerGrpcController,
        LedgerCommandConsumer,
      ],
      exports: [
        LedgerCommandConsumer,
        ProcessLedgerSagaCommandHandler,
        PostCaptureJournalHandler,
        GetJournalHandler,
        LedgerGrpcController,
      ],
    };
  }
}
