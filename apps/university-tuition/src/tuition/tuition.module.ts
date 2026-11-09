import { Module } from '@nestjs/common';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { ObligationDao } from './infrastructure/obligation.dao';
import { TuitionController } from './interfaces/http/tuition.controller';

import { SERVICE_CONFIG, type UniversityConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { WorkRunner } from '@ibanking/runtime/work-runner';
import {
  CloseConfirmationHandler,
  DecideConfirmationCommand,
  DecideConfirmationHandler,
  DeliverConfirmationCallbackCommand,
  DeliverConfirmationCallbackHandler,
  SubmitConfirmationHandler,
} from './application/commands';
import { ConfirmationStatusHandler } from './application/queries/confirmation-status.handler';
import { ConfirmationAdapter } from './infrastructure/confirmation.adapter';
import { BankingCallbackClient } from './infrastructure/banking-callback.client';
import { ConfirmationController } from './interfaces/http/confirmation.controller';
import { TerminalExportHandler } from './application/queries/terminal-export.handler';
import { TerminalExportDao } from './infrastructure/terminal-export.dao';
import {
  CALLBACK_PORT,
  CONFIRMATION_PORT,
  CONFIRMATION_READ_PORT,
  type CallbackPort,
  type ConfirmationPort,
  type ConfirmationReadPort,
} from './application/ports/confirmation.ports';
import {
  OBLIGATION_READ_PORT,
  type ObligationReadPort,
} from './application/ports/obligation-read.port';

@Module({
  controllers: [TuitionController, ConfirmationController],
  providers: [
    ObligationDao,
    ConfirmationAdapter,
    BankingCallbackClient,
    TerminalExportDao,
    { provide: CONFIRMATION_PORT, useExisting: ConfirmationAdapter },
    { provide: CONFIRMATION_READ_PORT, useExisting: ConfirmationAdapter },
    { provide: OBLIGATION_READ_PORT, useExisting: ObligationDao },
    { provide: CALLBACK_PORT, useExisting: BankingCallbackClient },
    {
      provide: TerminalExportHandler,
      useFactory: (dao: TerminalExportDao) => new TerminalExportHandler(dao),
      inject: [TerminalExportDao],
    },
    {
      provide: SubmitConfirmationHandler,
      useFactory: (store: ConfirmationPort) => new SubmitConfirmationHandler(store),
      inject: [CONFIRMATION_PORT],
    },
    {
      provide: CloseConfirmationHandler,
      useFactory: (store: ConfirmationPort) => new CloseConfirmationHandler(store),
      inject: [CONFIRMATION_PORT],
    },
    {
      provide: ConfirmationStatusHandler,
      useFactory: (store: ConfirmationReadPort) => new ConfirmationStatusHandler(store),
      inject: [CONFIRMATION_READ_PORT],
    },
    {
      provide: Symbol('DECIDE'),
      useFactory: (db: Postgres, config: UniversityConfig, store: ConfirmationPort) => {
        const handler = new DecideConfirmationHandler(store);
        return new WorkRunner(db, config, 'work', ['DECIDE'], (item) =>
          handler.execute(new DecideConfirmationCommand(item.payment_id)),
        );
      },
      inject: [Postgres, SERVICE_CONFIG, CONFIRMATION_PORT],
    },
    {
      provide: Symbol('CALLBACK'),
      useFactory: (
        db: Postgres,
        config: UniversityConfig,
        store: ConfirmationPort,
        callbacks: CallbackPort,
      ) => {
        const handler = new DeliverConfirmationCallbackHandler(store, callbacks);
        return new WorkRunner(db, config, 'work', ['CALLBACK'], (item) =>
          handler.execute(new DeliverConfirmationCallbackCommand(item.payment_id)),
        );
      },
      inject: [Postgres, SERVICE_CONFIG, CONFIRMATION_PORT, CALLBACK_PORT],
    },
    {
      provide: TuitionLookupHandler,
      useFactory: (obligations: ObligationReadPort) => new TuitionLookupHandler(obligations),
      inject: [OBLIGATION_READ_PORT],
    },
  ],
})
export class TuitionModule {}
