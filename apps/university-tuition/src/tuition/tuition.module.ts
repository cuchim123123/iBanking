import { Module } from '@nestjs/common';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { ObligationDao } from './infrastructure/obligation.dao';
import { TuitionController } from './interfaces/http/tuition.controller';

import { SERVICE_CONFIG, type UniversityConfig } from '../../../../packages/runtime/config';
import { Postgres } from '../../../../packages/runtime/postgres';
import { WorkRunner } from '../../../../packages/runtime/work-runner';
import { ConfirmationHandler, UniversityWorkHandler } from './application/commands/confirmation.handler';
import { ConfirmationStatusHandler } from './application/queries/confirmation-status.handler';
import { ConfirmationStore } from './infrastructure/confirmation.store';
import { BankingCallbackClient } from './infrastructure/banking-callback.client';
import { ConfirmationController } from './interfaces/http/confirmation.controller';
import { TerminalExportHandler } from './application/queries/terminal-export.handler';
import { TerminalExportDao } from './infrastructure/terminal-export.dao';

@Module({
  controllers: [TuitionController, ConfirmationController],
  providers: [
    ObligationDao, ConfirmationStore, BankingCallbackClient, TerminalExportDao,
    {
      provide: TerminalExportHandler,
      useFactory: (dao: TerminalExportDao) => new TerminalExportHandler(dao),
      inject: [TerminalExportDao],
    },
    ...[ConfirmationHandler, ConfirmationStatusHandler].map(handler => ({
      provide: handler,
      useFactory: (store: ConfirmationStore) => new handler(store),
      inject: [ConfirmationStore],
    })),
    ...(['DECIDE', 'CALLBACK'] as const).map(operation => ({
      provide: Symbol(operation),
      useFactory: (db: Postgres, config: UniversityConfig, store: ConfirmationStore, callbacks: BankingCallbackClient) => {
        const handler = new UniversityWorkHandler(store, callbacks);
        return new WorkRunner(db, config, 'work', [operation], item => handler.execute(item));
      },
      inject: [Postgres, SERVICE_CONFIG, ConfirmationStore, BankingCallbackClient],
    })),
    {
      provide: TuitionLookupHandler,
      useFactory: (obligations: ObligationDao) => new TuitionLookupHandler(obligations),
      inject: [ObligationDao],
    },
  ],
})
export class TuitionModule {}
