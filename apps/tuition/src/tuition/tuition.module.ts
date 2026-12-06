import { Module } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts/uuid';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { WorkRunner } from '@ibanking/runtime/work-runner';
import {
  ClearStudentSnapshotsHandler,
  CloseConfirmationHandler,
  DecideConfirmationCommand,
  DecideConfirmationHandler,
  DeleteStudentObligationHandler,
  DeleteStudentSnapshotHandler,
  DeliverConfirmationCallbackCommand,
  DeliverConfirmationCallbackHandler,
  MarkStudentObligationPaidHandler,
  ReconcileStudentSnapshotsHandler,
  SetStudentObligationHandler,
  SubmitConfirmationHandler,
  SyncStudentSnapshotsHandler,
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
  OBLIGATION_ADMIN_READ_PORT,
  type ObligationAdminReadPort,
} from './application/ports/dao/obligation-admin-read.dao.port';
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
  STUDENT_DIRECTORY_PORT,
  type StudentDirectoryPort,
} from './application/ports/external/student-directory.port';
import {
  CONFIRMATION_UOW_PORT,
  type ConfirmationUnitOfWork,
} from './application/ports/transactions/confirmation.unit-of-work.port';
import {
  OBLIGATION_ADMIN_UOW_PORT,
  type ObligationAdminUnitOfWork,
} from './application/ports/transactions/obligation-admin.unit-of-work.port';
import { ConfirmationStatusHandler } from './application/queries/confirmation-status.handler';
import { ObligationAdminHandler } from './application/queries/obligation-admin.handler';
import { TerminalExportHandler } from './application/queries/terminal-export.handler';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { BankingCallbackClient } from './infrastructure/clients/banking-callback.client';
import { StudentDirectoryClient } from './infrastructure/clients/student-directory.client';
import { PostgresConfirmationDao } from './infrastructure/persistence/dao/postgres-confirmation.dao';
import { PrismaObligationAdminDao } from './infrastructure/persistence/dao/prisma-obligation-admin.dao';
import { PrismaObligationDao } from './infrastructure/persistence/dao/prisma-obligation.dao';
import { PrismaTerminalExportDao } from './infrastructure/persistence/dao/prisma-terminal-export.dao';
import { PostgresConfirmationUnitOfWork } from './infrastructure/persistence/transactions/postgres-confirmation.unit-of-work';
import { PrismaObligationAdminUnitOfWork } from './infrastructure/persistence/transactions/prisma-obligation-admin.unit-of-work';
import { StudentSnapshotReconcilerRunner } from './infrastructure/scheduling/student-snapshot-reconciler.runner';
import { ConfirmationController } from './presentation/http/confirmation.controller';
import { InternalStudentSyncController } from './presentation/http/internal-student-sync.controller';
import { PartnerAuthGuard } from './presentation/http/partner-auth.guard';
import { TuitionAdminController } from './presentation/http/tuition-admin.controller';
import { TuitionController } from './presentation/http/tuition.controller';

export const TUITION_WORK_RUNNERS = {
  DECIDE: Symbol('TUITION_WORK_DECIDE'),
  CALLBACK: Symbol('TUITION_WORK_CALLBACK'),
} as const;

@Module({
  controllers: [
    ConfirmationController,
    InternalStudentSyncController,
    TuitionController,
    TuitionAdminController,
  ],
  providers: [
    PartnerAuthGuard,
    AdminAuthGuard,
    PrismaObligationDao,
    PrismaObligationAdminDao,
    PrismaObligationAdminUnitOfWork,
    PostgresConfirmationDao,
    PrismaTerminalExportDao,
    PostgresConfirmationUnitOfWork,
    BankingCallbackClient,
    StudentDirectoryClient,
    StudentSnapshotReconcilerRunner,
    { provide: OBLIGATION_READ_PORT, useExisting: PrismaObligationDao },
    { provide: OBLIGATION_ADMIN_READ_PORT, useExisting: PrismaObligationAdminDao },
    { provide: OBLIGATION_ADMIN_UOW_PORT, useExisting: PrismaObligationAdminUnitOfWork },
    { provide: CONFIRMATION_READ_PORT, useExisting: PostgresConfirmationDao },
    { provide: CALLBACK_SOURCE_PORT, useExisting: PostgresConfirmationDao },
    { provide: TERMINAL_EXPORT_READ_PORT, useExisting: PrismaTerminalExportDao },
    { provide: CONFIRMATION_UOW_PORT, useExisting: PostgresConfirmationUnitOfWork },
    { provide: CALLBACK_PORT, useExisting: BankingCallbackClient },
    { provide: STUDENT_DIRECTORY_PORT, useExisting: StudentDirectoryClient },
    {
      provide: SubmitConfirmationHandler,
      useFactory: (uow: ConfirmationUnitOfWork) =>
        new SubmitConfirmationHandler(uow, submissionFingerprint),
      inject: [CONFIRMATION_UOW_PORT],
    },
    {
      provide: CloseConfirmationHandler,
      useFactory: (uow: ConfirmationUnitOfWork) =>
        new CloseConfirmationHandler(uow, submissionFingerprint),
      inject: [CONFIRMATION_UOW_PORT],
    },
    {
      provide: TerminalExportHandler,
      useFactory: (results: TerminalExportReadPort) => new TerminalExportHandler(results),
      inject: [TERMINAL_EXPORT_READ_PORT],
    },
    {
      provide: ConfirmationStatusHandler,
      useFactory: (confirmations: ConfirmationReadPort) =>
        new ConfirmationStatusHandler(confirmations),
      inject: [CONFIRMATION_READ_PORT],
    },
    {
      provide: ObligationAdminHandler,
      useFactory: (reader: ObligationAdminReadPort) => new ObligationAdminHandler(reader),
      inject: [OBLIGATION_ADMIN_READ_PORT],
    },
    {
      provide: SetStudentObligationHandler,
      useFactory: (uow: ObligationAdminUnitOfWork, directory: StudentDirectoryPort) =>
        new SetStudentObligationHandler(uow, directory),
      inject: [OBLIGATION_ADMIN_UOW_PORT, STUDENT_DIRECTORY_PORT],
    },
    {
      provide: DeleteStudentSnapshotHandler,
      useFactory: (uow: ObligationAdminUnitOfWork, config: TuitionConfig) =>
        new DeleteStudentSnapshotHandler(
          uow,
          config.FIXTURE_ADMIN_ENABLED && config.NODE_ENV !== 'production',
        ),
      inject: [OBLIGATION_ADMIN_UOW_PORT, SERVICE_CONFIG],
    },
    {
      provide: ClearStudentSnapshotsHandler,
      useFactory: (uow: ObligationAdminUnitOfWork, config: TuitionConfig) =>
        new ClearStudentSnapshotsHandler(
          uow,
          config.FIXTURE_ADMIN_ENABLED && config.NODE_ENV !== 'production',
        ),
      inject: [OBLIGATION_ADMIN_UOW_PORT, SERVICE_CONFIG],
    },
    {
      provide: DeleteStudentObligationHandler,
      useFactory: (uow: ObligationAdminUnitOfWork, config: TuitionConfig) =>
        new DeleteStudentObligationHandler(
          uow,
          config.FIXTURE_ADMIN_ENABLED && config.NODE_ENV !== 'production',
        ),
      inject: [OBLIGATION_ADMIN_UOW_PORT, SERVICE_CONFIG],
    },
    {
      provide: MarkStudentObligationPaidHandler,
      useFactory: (uow: ObligationAdminUnitOfWork, config: TuitionConfig) =>
        new MarkStudentObligationPaidHandler(
          uow,
          config.FIXTURE_ADMIN_ENABLED && config.NODE_ENV !== 'production',
        ),
      inject: [OBLIGATION_ADMIN_UOW_PORT, SERVICE_CONFIG],
    },
    {
      provide: SyncStudentSnapshotsHandler,
      useFactory: (uow: ObligationAdminUnitOfWork) => new SyncStudentSnapshotsHandler(uow),
      inject: [OBLIGATION_ADMIN_UOW_PORT],
    },
    {
      provide: ReconcileStudentSnapshotsHandler,
      useFactory: (directory: StudentDirectoryPort, uow: ObligationAdminUnitOfWork) =>
        new ReconcileStudentSnapshotsHandler(directory, uow),
      inject: [STUDENT_DIRECTORY_PORT, OBLIGATION_ADMIN_UOW_PORT],
    },
    {
      provide: TUITION_WORK_RUNNERS.DECIDE,
      useFactory: (db: Postgres, config: TuitionConfig, uow: ConfirmationUnitOfWork) => {
        const handler = new DecideConfirmationHandler(uow, config.PARTNER_BANK_ID, uuidv7);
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
        config: TuitionConfig,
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
