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
  CALLBACK_SOURCE_PORT,
  type CallbackSourcePort,
} from './application/ports/dao/callback-source.dao.port';
import {
  CONFIRMATION_READ_PORT,
  type ConfirmationReadPort,
} from './application/ports/dao/confirmation-read.dao.port';
import {
  OBLIGATION_READ_PORT,
  type ObligationReadPort,
} from './application/ports/dao/obligation-read.dao.port';
import {
  TERMINAL_EXPORT_READ_PORT,
  type TerminalExportReadPort,
} from './application/ports/dao/terminal-export.dao.port';
import { CALLBACK_PORT, type CallbackPort } from './application/ports/external/callback.port';
import {
  CONFIRMATION_UOW_PORT,
  type ConfirmationUnitOfWork,
} from './application/ports/transactions/confirmation.unit-of-work.port';
import { ConfirmationStatusHandler } from './application/queries/confirmation-status.handler';
import { TerminalExportHandler } from './application/queries/terminal-export.handler';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { BankingCallbackClient } from './infrastructure/clients/banking-callback.client';
import { PostgresConfirmationDao } from './infrastructure/persistence/dao/postgres-confirmation.dao';
import { PrismaObligationDao } from './infrastructure/persistence/dao/prisma-obligation.dao';
import { PrismaTerminalExportDao } from './infrastructure/persistence/dao/prisma-terminal-export.dao';
import { PostgresConfirmationUnitOfWork } from './infrastructure/persistence/transactions/postgres-confirmation.unit-of-work';
import { ConfirmationController } from './presentation/http/confirmation.controller';
import { PartnerAuthGuard } from './presentation/http/partner-auth.guard';
import { TuitionController } from './presentation/http/tuition.controller';

export const TUITION_WORK_RUNNERS = {
  DECIDE: Symbol('TUITION_WORK_RUNNER_DECIDE'),
  CALLBACK: Symbol('TUITION_WORK_RUNNER_CALLBACK'),
} as const;

@Module({
  controllers: [TuitionController, ConfirmationController],
  providers: [
    PrismaObligationDao,
    PrismaTerminalExportDao,
    PostgresConfirmationDao,
    PostgresConfirmationUnitOfWork,
    BankingCallbackClient,
    PartnerAuthGuard,
    { provide: CONFIRMATION_UOW_PORT, useExisting: PostgresConfirmationUnitOfWork },
    { provide: CONFIRMATION_READ_PORT, useExisting: PostgresConfirmationDao },
    { provide: CALLBACK_SOURCE_PORT, useExisting: PostgresConfirmationDao },
    { provide: OBLIGATION_READ_PORT, useExisting: PrismaObligationDao },
    { provide: CALLBACK_PORT, useExisting: BankingCallbackClient },
    { provide: TERMINAL_EXPORT_READ_PORT, useExisting: PrismaTerminalExportDao },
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
      provide: TUITION_WORK_RUNNERS.DECIDE,
      useFactory: (db: Postgres, config: UniversityConfig, uow: ConfirmationUnitOfWork) => {
        const handler = new DecideConfirmationHandler(uow, config.PARTNER_BANK_ID);
        return new WorkRunner(db, config, 'work', ['DECIDE'], (item) =>
          handler.execute(new DecideConfirmationCommand(item.payment_id)),
        );
      },
      inject: [Postgres, SERVICE_CONFIG, CONFIRMATION_UOW_PORT],
    },
    {
      provide: TUITION_WORK_RUNNERS.CALLBACK,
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
