import { Module } from '@nestjs/common';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { ObligationDao } from './infrastructure/obligation.dao';
import { TuitionController } from './interfaces/http/tuition.controller';

import { SERVICE_CONFIG, type UniversityConfig } from '../../../../packages/runtime/config';
import { Postgres } from '../../../../packages/runtime/postgres';
import { WorkRunner } from '../../../../packages/runtime/work-runner';
import { CloseConfirmationHandler } from './application/commands/close-confirmation/close-confirmation.handler';
import { DecideConfirmationCommand } from './application/commands/decide-confirmation/decide-confirmation.command';
import { DecideConfirmationHandler } from './application/commands/decide-confirmation/decide-confirmation.handler';
import { DeliverConfirmationCallbackCommand } from './application/commands/deliver-confirmation-callback/deliver-confirmation-callback.command';
import { DeliverConfirmationCallbackHandler } from './application/commands/deliver-confirmation-callback/deliver-confirmation-callback.handler';
import { SubmitConfirmationHandler } from './application/commands/submit-confirmation/submit-confirmation.handler';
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
    ...[SubmitConfirmationHandler, CloseConfirmationHandler, ConfirmationStatusHandler].map(handler => ({
      provide: handler,
      useFactory: (store: ConfirmationStore) => new handler(store),
      inject: [ConfirmationStore],
    })),
    {
      provide: Symbol('DECIDE'),
      useFactory: (db: Postgres, config: UniversityConfig, store: ConfirmationStore) => {
        const handler = new DecideConfirmationHandler(store);
        return new WorkRunner(db, config, 'work', ['DECIDE'],
          item => handler.execute(new DecideConfirmationCommand(item.payment_id)));
      },
      inject: [Postgres, SERVICE_CONFIG, ConfirmationStore],
    },
    {
      provide: Symbol('CALLBACK'),
      useFactory: (db: Postgres, config: UniversityConfig, store: ConfirmationStore, callbacks: BankingCallbackClient) => {
        const handler = new DeliverConfirmationCallbackHandler(store, callbacks);
        return new WorkRunner(db, config, 'work', ['CALLBACK'],
          item => handler.execute(new DeliverConfirmationCallbackCommand(item.payment_id)));
      },
      inject: [Postgres, SERVICE_CONFIG, ConfirmationStore, BankingCallbackClient],
    },
    {
      provide: TuitionLookupHandler,
      useFactory: (obligations: ObligationDao) => new TuitionLookupHandler(obligations),
      inject: [ObligationDao],
    },
  ],
})
export class TuitionModule {}
