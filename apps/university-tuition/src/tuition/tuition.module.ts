import { Module } from '@nestjs/common';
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
import {
  CALLBACK_PORT,
  CALLBACK_SOURCE_PORT,
  CONFIRMATION_READ_PORT,
  CONFIRMATION_UOW_PORT,
  type CallbackPort,
  type CallbackSourcePort,
  type ConfirmationReadPort,
  type ConfirmationUnitOfWork,
} from './application/ports/confirmation.ports';
import {
  OBLIGATION_READ_PORT,
  type ObligationReadPort,
} from './application/ports/obligation-read.port';
import {
  TERMINAL_EXPORT_READ_PORT,
  type TerminalExportReadPort,
} from './application/ports/terminal-export-read.port';
import { ConfirmationStatusHandler } from './application/queries/confirmation-status.handler';
import { TerminalExportHandler } from './application/queries/terminal-export.handler';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { BankingCallbackClient } from './infrastructure/banking-callback.client';
import { ConfirmationAdapter } from './infrastructure/confirmation.adapter';
import { ObligationDao } from './infrastructure/obligation.dao';
import { TerminalExportDao } from './infrastructure/terminal-export.dao';
import { ConfirmationController } from './interfaces/http/confirmation.controller';
import { PartnerAuthGuard } from './interfaces/http/partner-auth.guard';
import { TuitionController } from './interfaces/http/tuition.controller';

@Module({
  controllers: [TuitionController, ConfirmationController],
  providers: [
    ObligationDao,
    ConfirmationAdapter,
    BankingCallbackClient,
    TerminalExportDao,
    PartnerAuthGuard,
    { provide: CONFIRMATION_UOW_PORT, useExisting: ConfirmationAdapter },
    { provide: CONFIRMATION_READ_PORT, useExisting: ConfirmationAdapter },
    { provide: CALLBACK_SOURCE_PORT, useExisting: ConfirmationAdapter },
    { provide: OBLIGATION_READ_PORT, useExisting: ObligationDao },
    { provide: CALLBACK_PORT, useExisting: BankingCallbackClient },
    { provide: TERMINAL_EXPORT_READ_PORT, useExisting: TerminalExportDao },
    {
      provide: TerminalExportHandler,
      useFactory: (dao: TerminalExportReadPort) => new TerminalExportHandler(dao),
      inject: [TERMINAL_EXPORT_READ_PORT],
    },
    {
      provide: SubmitConfirmationHandler,
      useFactory: (uow: ConfirmationUnitOfWork) => new SubmitConfirmationHandler(uow),
      inject: [CONFIRMATION_UOW_PORT],
    },
    {
      provide: CloseConfirmationHandler,
      useFactory: (uow: ConfirmationUnitOfWork) => new CloseConfirmationHandler(uow),
      inject: [CONFIRMATION_UOW_PORT],
    },
    {
      provide: ConfirmationStatusHandler,
      useFactory: (confirmations: ConfirmationReadPort) =>
        new ConfirmationStatusHandler(confirmations),
      inject: [CONFIRMATION_READ_PORT],
    },
    {
      provide: Symbol('DECIDE'),
      useFactory: (db: Postgres, config: UniversityConfig, uow: ConfirmationUnitOfWork) => {
        const handler = new DecideConfirmationHandler(uow, config.PARTNER_BANK_ID);
        return new WorkRunner(db, config, 'work', ['DECIDE'], (item) =>
          handler.execute(new DecideConfirmationCommand(item.payment_id)),
        );
      },
      inject: [Postgres, SERVICE_CONFIG, CONFIRMATION_UOW_PORT],
    },
    {
      provide: Symbol('CALLBACK'),
      useFactory: (
        db: Postgres,
        config: UniversityConfig,
        sources: CallbackSourcePort,
        callbacks: CallbackPort,
      ) => {
        const handler = new DeliverConfirmationCallbackHandler(sources, callbacks);
        return new WorkRunner(db, config, 'work', ['CALLBACK'], (item) =>
          handler.execute(new DeliverConfirmationCallbackCommand(item.payment_id)),
        );
      },
      inject: [Postgres, SERVICE_CONFIG, CALLBACK_SOURCE_PORT, CALLBACK_PORT],
    },
    {
      provide: TuitionLookupHandler,
      useFactory: (obligations: ObligationReadPort) => new TuitionLookupHandler(obligations),
      inject: [OBLIGATION_READ_PORT],
    },
  ],
})
export class TuitionModule {}
