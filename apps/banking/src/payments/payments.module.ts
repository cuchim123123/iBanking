import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PAYMENT_TERMS_VERSION } from '@ibanking/contracts/payment-terms';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { WorkRunner, type WorkItem, type WorkResult } from '@ibanking/runtime/work-runner';
import { CustomersModule } from '../customers/customers.module';
import {
  TUITION_READ_PORT,
  type TuitionReadPort,
} from '../tuition-lookup/application/ports/tuition-read.port';
import { TuitionLookupModule } from '../tuition-lookup/tuition-lookup.module';
import {
  FinalizePaymentHandler,
  InitiatePaymentHandler,
  ReceiveUniversityOutcomeHandler,
  ResolvePaymentCommand,
  ResolvePaymentHandler,
  RevalidatePaymentCommand,
  RevalidatePaymentHandler,
  SendOtpCommand,
  SendOtpHandler,
  SendReceiptCommand,
  SendReceiptHandler,
  VerifyOtpHandler,
} from './application/commands';
import {
  PAYMENT_AUTHORIZATION_UOW_PORT,
  type PaymentAuthorizationUnitOfWork,
} from './application/ports/transactions/payment-authorization.unit-of-work.port';
import {
  OTP_DELIVERY_UOW_PORT,
  type OtpDeliveryUnitOfWork,
} from './application/ports/transactions/otp-delivery.unit-of-work.port';
import {
  PAYMENT_HISTORY_READ_PORT,
  type PaymentHistoryReadPort,
} from './application/ports/dao/payment-history.dao.port';
import {
  PAYMENT_STATUS_READ_PORT,
  type PaymentStatusReadPort,
} from './application/ports/dao/payment-status.dao.port';
import {
  PAYMENT_TIMELINE_READ_PORT,
  type PaymentTimelineReadPort,
} from './application/ports/dao/payment-timeline.dao.port';
import {
  READ_MODEL_OBSERVABILITY_PORT,
  READ_PROJECTION_WATERMARK_PORT,
  WRITE_PAYER_WATERMARK_PORT,
  type ReadModelObservabilityPort,
  type ReadProjectionWatermarkPort,
  type WritePayerWatermarkPort,
} from './application/ports/dao/read-model-watermark.port';
import {
  PAYMENT_INITIATION_UOW_PORT,
  type PaymentInitiationUnitOfWork,
} from './application/ports/transactions/payment-initiation.unit-of-work.port';
import {
  FINALIZATION_UOW_PORT,
  PAYMENT_DISPATCH_PORT,
  PAYMENT_HOLD_PORT,
  type PaymentDispatchPort,
  type PaymentFinalizationUnitOfWork,
  type PaymentHoldPort,
} from './application/ports/transactions/payment-settlement.unit-of-work.port';
import {
  RECEIPT_READ_PORT,
  type ReceiptReadPort,
} from './application/ports/dao/receipt-read.dao.port';
import {
  OTP_DELIVERY_QUEUE_PORT,
  type OtpDeliveryQueuePort,
} from './application/ports/external/otp-delivery-queue.port';
import { OTP_MAIL_PORT, type OtpMailPort } from './application/ports/external/otp-mail.port';
import {
  RECEIPT_MAIL_PORT,
  type ReceiptMailPort,
} from './application/ports/external/receipt-mail.port';
import {
  UNIVERSITY_SETTLEMENT_PORT,
  type UniversitySettlementPort,
} from './application/ports/external/university-settlement.port';
import {
  CqrsPaymentHistoryRouter,
  CqrsPaymentStatusRouter,
  CqrsPaymentTimelineRouter,
} from './application/queries/cqrs-read-routers';
import { PaymentHistoryHandler } from './application/queries/payment-history.handler';
import { PaymentStatusHandler } from './application/queries/payment-status.handler';
import { PaymentTimelineHandler } from './application/queries/payment-timeline.handler';
import { UniversitySettlementClient } from './infrastructure/clients/university-settlement.client';
import { SettlementSignalRunner } from './infrastructure/messaging/kafka/settlement-signal.runner';
import { SmtpMailAdapter } from './infrastructure/messaging/smtp-mail.adapter';
import { ReadModelObservabilityService } from './infrastructure/observability/read-model-observability.service';
import { MongoPaymentHistoryDao } from './infrastructure/persistence/dao/mongo-payment-history.dao';
import { MongoPaymentStatusDao } from './infrastructure/persistence/dao/mongo-payment-status.dao';
import { MongoPaymentTimelineDao } from './infrastructure/persistence/dao/mongo-payment-timeline.dao';
import { MongoReadProjectionWatermarkDao } from './infrastructure/persistence/dao/mongo-read-projection-watermark.dao';
import { PostgresWritePayerWatermarkDao } from './infrastructure/persistence/dao/postgres-payer-watermark.dao';
import { PostgresReceiptDao } from './infrastructure/persistence/dao/postgres-receipt.dao';
import { PostgresWritePaymentTimelineDao } from './infrastructure/persistence/dao/postgres-write-payment-timeline.dao';
import { PrismaPaymentHistoryDao } from './infrastructure/persistence/dao/prisma-payment-history.dao';
import { PrismaPaymentStatusDao } from './infrastructure/persistence/dao/prisma-payment-status.dao';
import { PostgresOtpDeliveryUnitOfWork } from './infrastructure/persistence/transactions/postgres-otp-delivery.unit-of-work';
import { PostgresPaymentAuthorizationUnitOfWork } from './infrastructure/persistence/transactions/postgres-payment-authorization.unit-of-work';
import { PostgresPaymentSettlementUnitOfWork } from './infrastructure/persistence/transactions/postgres-payment-settlement.unit-of-work';
import { PrismaPaymentInitiationUnitOfWork } from './infrastructure/persistence/transactions/prisma-payment-initiation.unit-of-work';
import { PaymentTimelineController } from './presentation/http/payment-timeline.controller';
import { PaymentController } from './presentation/http/payment.controller';
import { ReadSourceHeaderInterceptor } from './presentation/http/read-source.interceptor';
import { UniversityCallbackController } from './presentation/http/university-callback.controller';
import { UniversityCallbackGuard } from './presentation/http/university-callback.guard';

type WorkerDependencies = {
  db: Postgres;
  holds: PaymentHoldPort;
  dispatches: PaymentDispatchPort;
  receipts: ReceiptReadPort;
  university: UniversitySettlementPort;
  mail: ReceiptMailPort;
  finalize: FinalizePaymentHandler;
};

export const PAYMENT_WORK_RUNNERS = {
  OTP_EMAIL: Symbol('PAYMENT_WORK_RUNNER_OTP_EMAIL'),
  REVALIDATE: Symbol('PAYMENT_WORK_RUNNER_REVALIDATE'),
  RESOLVE: Symbol('PAYMENT_WORK_RUNNER_RESOLVE'),
  RECEIPT: Symbol('PAYMENT_WORK_RUNNER_RECEIPT'),
} as const;

type OutboxWorkerOperation = Exclude<keyof typeof PAYMENT_WORK_RUNNERS, 'OTP_EMAIL'>;

const workHandlers = {
  REVALIDATE: ({ holds, university }: WorkerDependencies) => {
    const handler = new RevalidatePaymentHandler(holds, university);
    return ({ payment_id }: WorkItem) => handler.execute(new RevalidatePaymentCommand(payment_id));
  },
  RESOLVE: ({ dispatches, university, finalize }: WorkerDependencies) => {
    const handler = new ResolvePaymentHandler(dispatches, university, finalize);
    return ({ payment_id }: WorkItem) => handler.execute(new ResolvePaymentCommand(payment_id));
  },
  RECEIPT: ({ db, receipts, mail }: WorkerDependencies) => {
    const handler = new SendReceiptHandler(receipts, mail, async (paymentId) => {
      await db.read(
        `INSERT INTO email_deliveries (
           dedupe_key, kind, payment_id, status, attempts, last_error, updated_at
         )
         VALUES ($1, 'RECEIPT_EMAIL', $2::uuid, 'ACCEPTED_BY_SMTP', 1, NULL, clock_timestamp())
         ON CONFLICT (dedupe_key) DO UPDATE
         SET status = 'ACCEPTED_BY_SMTP',
             last_error = NULL,
             updated_at = clock_timestamp()`,
        [`RECEIPT_EMAIL:${paymentId}`, paymentId],
      );
    });
    return ({ payment_id }: WorkItem) => handler.execute(new SendReceiptCommand(payment_id));
  },
} satisfies Record<
  OutboxWorkerOperation,
  (dependencies: WorkerDependencies) => (item: WorkItem) => Promise<WorkResult>
>;

@Module({
  imports: [CustomersModule, TuitionLookupModule],
  controllers: [PaymentController, PaymentTimelineController, UniversityCallbackController],
  providers: [
    PrismaPaymentInitiationUnitOfWork,
    PostgresOtpDeliveryUnitOfWork,
    PrismaPaymentStatusDao,
    PrismaPaymentHistoryDao,
    MongoPaymentHistoryDao,
    MongoPaymentStatusDao,
    MongoPaymentTimelineDao,
    PostgresWritePaymentTimelineDao,
    PostgresWritePayerWatermarkDao,
    MongoReadProjectionWatermarkDao,
    ReadModelObservabilityService,
    PostgresReceiptDao,
    SmtpMailAdapter,
    PostgresPaymentSettlementUnitOfWork,
    UniversitySettlementClient,
    PostgresPaymentAuthorizationUnitOfWork,
    UniversityCallbackGuard,
    { provide: APP_INTERCEPTOR, useClass: ReadSourceHeaderInterceptor },
    { provide: PAYMENT_HOLD_PORT, useExisting: PostgresPaymentSettlementUnitOfWork },
    { provide: PAYMENT_DISPATCH_PORT, useExisting: PostgresPaymentSettlementUnitOfWork },
    { provide: RECEIPT_READ_PORT, useExisting: PostgresReceiptDao },
    { provide: FINALIZATION_UOW_PORT, useExisting: PostgresPaymentSettlementUnitOfWork },
    { provide: UNIVERSITY_SETTLEMENT_PORT, useExisting: UniversitySettlementClient },
    { provide: RECEIPT_MAIL_PORT, useExisting: SmtpMailAdapter },
    { provide: PAYMENT_INITIATION_UOW_PORT, useExisting: PrismaPaymentInitiationUnitOfWork },
    { provide: OTP_DELIVERY_UOW_PORT, useExisting: PostgresOtpDeliveryUnitOfWork },
    { provide: OTP_MAIL_PORT, useExisting: SmtpMailAdapter },
    {
      provide: PAYMENT_AUTHORIZATION_UOW_PORT,
      useExisting: PostgresPaymentAuthorizationUnitOfWork,
    },
    { provide: WRITE_PAYER_WATERMARK_PORT, useExisting: PostgresWritePayerWatermarkDao },
    { provide: READ_PROJECTION_WATERMARK_PORT, useExisting: MongoReadProjectionWatermarkDao },
    { provide: READ_MODEL_OBSERVABILITY_PORT, useExisting: ReadModelObservabilityService },
    {
      provide: PAYMENT_HISTORY_READ_PORT,
      useFactory: (
        writeDao: PrismaPaymentHistoryDao,
        readDao: MongoPaymentHistoryDao,
        config: BankingConfig,
        writeWatermarks: WritePayerWatermarkPort,
        readWatermarks: ReadProjectionWatermarkPort,
        observability: ReadModelObservabilityPort,
      ) =>
        new CqrsPaymentHistoryRouter(writeDao, readDao, {
          mode: config.READ_MODEL_MODE,
          writeWatermarks,
          readWatermarks,
          observability,
        }),
      inject: [
        PrismaPaymentHistoryDao,
        MongoPaymentHistoryDao,
        SERVICE_CONFIG,
        WRITE_PAYER_WATERMARK_PORT,
        READ_PROJECTION_WATERMARK_PORT,
        READ_MODEL_OBSERVABILITY_PORT,
      ],
    },
    {
      provide: PAYMENT_STATUS_READ_PORT,
      useFactory: (
        writeDao: PrismaPaymentStatusDao,
        readDao: MongoPaymentStatusDao,
        config: BankingConfig,
        writeWatermarks: WritePayerWatermarkPort,
        readWatermarks: ReadProjectionWatermarkPort,
        observability: ReadModelObservabilityPort,
      ) =>
        new CqrsPaymentStatusRouter(writeDao, readDao, {
          mode: config.READ_MODEL_MODE,
          writeWatermarks,
          readWatermarks,
          observability,
        }),
      inject: [
        PrismaPaymentStatusDao,
        MongoPaymentStatusDao,
        SERVICE_CONFIG,
        WRITE_PAYER_WATERMARK_PORT,
        READ_PROJECTION_WATERMARK_PORT,
        READ_MODEL_OBSERVABILITY_PORT,
      ],
    },
    {
      provide: PAYMENT_TIMELINE_READ_PORT,
      useFactory: (
        writeDao: PostgresWritePaymentTimelineDao,
        readDao: MongoPaymentTimelineDao,
        config: BankingConfig,
        writeWatermarks: WritePayerWatermarkPort,
        readWatermarks: ReadProjectionWatermarkPort,
        observability: ReadModelObservabilityPort,
      ) =>
        new CqrsPaymentTimelineRouter(writeDao, readDao, {
          mode: config.READ_MODEL_MODE,
          writeWatermarks,
          readWatermarks,
          observability,
        }),
      inject: [
        PostgresWritePaymentTimelineDao,
        MongoPaymentTimelineDao,
        SERVICE_CONFIG,
        WRITE_PAYER_WATERMARK_PORT,
        READ_PROJECTION_WATERMARK_PORT,
        READ_MODEL_OBSERVABILITY_PORT,
      ],
    },
    {
      provide: PaymentTimelineHandler,
      useFactory: (timelines: PaymentTimelineReadPort) => new PaymentTimelineHandler(timelines),
      inject: [PAYMENT_TIMELINE_READ_PORT],
    },
    {
      provide: FinalizePaymentHandler,
      useFactory: (uow: PaymentFinalizationUnitOfWork, config: BankingConfig) =>
        new FinalizePaymentHandler(uow, config.PARTNER_BANK_ID),
      inject: [FINALIZATION_UOW_PORT, SERVICE_CONFIG],
    },
    {
      provide: ReceiveUniversityOutcomeHandler,
      useFactory: (finalize: FinalizePaymentHandler) =>
        new ReceiveUniversityOutcomeHandler(finalize),
      inject: [FinalizePaymentHandler],
    },
    {
      provide: PaymentHistoryHandler,
      useFactory: (dao: PaymentHistoryReadPort) => new PaymentHistoryHandler(dao),
      inject: [PAYMENT_HISTORY_READ_PORT],
    },
    {
      provide: PAYMENT_WORK_RUNNERS.OTP_EMAIL,
      useFactory: (
        db: Postgres,
        config: BankingConfig,
        deliveries: OtpDeliveryUnitOfWork,
        mail: OtpMailPort,
      ) => {
        if (config.EMAIL_TRANSPORT_MODE === 'kafka') {
          return { trigger() {} };
        }
        const handler = new SendOtpHandler(deliveries, mail);
        return new WorkRunner(db, config, 'otp_outbox', ['OTP_EMAIL'], ({ payment_id }: WorkItem) =>
          handler.execute(new SendOtpCommand(payment_id)),
        );
      },
      inject: [Postgres, SERVICE_CONFIG, OTP_DELIVERY_UOW_PORT, OTP_MAIL_PORT],
    },
    {
      provide: OTP_DELIVERY_QUEUE_PORT,
      useFactory: (runner: Pick<WorkRunner, 'trigger'>): OtpDeliveryQueuePort => ({
        scheduleImmediate: () => runner.trigger(),
      }),
      inject: [PAYMENT_WORK_RUNNERS.OTP_EMAIL],
    },
    ...(Object.keys(workHandlers) as OutboxWorkerOperation[]).map((operation) => ({
      provide: PAYMENT_WORK_RUNNERS[operation],
      useFactory: (
        db: Postgres,
        config: BankingConfig,
        holds: PaymentHoldPort,
        dispatches: PaymentDispatchPort,
        receipts: ReceiptReadPort,
        university: UniversitySettlementPort,
        mail: ReceiptMailPort,
        finalize: FinalizePaymentHandler,
      ) => {
        const disabledForKafkaEmail =
          operation === 'RECEIPT' && config.EMAIL_TRANSPORT_MODE === 'kafka';
        const disabledForExternalWorker =
          (operation === 'REVALIDATE' || operation === 'RESOLVE') &&
          config.BANKING_WORKERS_MODE === 'external';
        if (disabledForKafkaEmail || disabledForExternalWorker) {
          return { trigger() {} };
        }
        const pollMs =
          (operation === 'REVALIDATE' || operation === 'RESOLVE') &&
          config.SETTLEMENT_TRANSPORT_MODE === 'kafka'
            ? config.WORK_SWEEP_MS
            : config.WORK_POLL_MS;
        return new WorkRunner(
          db,
          config,
          'outbox',
          [operation],
          workHandlers[operation]({ db, holds, dispatches, receipts, university, mail, finalize }),
          pollMs,
        );
      },
      inject: [
        Postgres,
        SERVICE_CONFIG,
        PAYMENT_HOLD_PORT,
        PAYMENT_DISPATCH_PORT,
        RECEIPT_READ_PORT,
        UNIVERSITY_SETTLEMENT_PORT,
        RECEIPT_MAIL_PORT,
        FinalizePaymentHandler,
      ],
    })),
    {
      provide: PaymentStatusHandler,
      useFactory: (statuses: PaymentStatusReadPort) => new PaymentStatusHandler(statuses),
      inject: [PAYMENT_STATUS_READ_PORT],
    },
    {
      provide: InitiatePaymentHandler,
      useFactory: (
        uow: PaymentInitiationUnitOfWork,
        tuition: TuitionReadPort,
        otpQueue: OtpDeliveryQueuePort,
        config: BankingConfig,
      ) =>
        new InitiatePaymentHandler(
          uow,
          tuition,
          otpQueue,
          PAYMENT_TERMS_VERSION,
          config.OTP_ISSUANCE_LIMIT,
        ),
      inject: [
        PAYMENT_INITIATION_UOW_PORT,
        TUITION_READ_PORT,
        OTP_DELIVERY_QUEUE_PORT,
        SERVICE_CONFIG,
      ],
    },
    {
      provide: SettlementSignalRunner,
      useFactory: (
        config: BankingConfig,
        revalidateRunner: Pick<WorkRunner, 'trigger'>,
        resolveRunner: Pick<WorkRunner, 'trigger'>,
      ) =>
        new SettlementSignalRunner(
          config,
          {
            triggerRevalidate: () => revalidateRunner.trigger(),
            triggerResolve: () => resolveRunner.trigger(),
          },
          {
            active:
              config.BANKING_WORKERS_MODE === 'inline' &&
              config.SETTLEMENT_TRANSPORT_MODE === 'kafka',
          },
        ),
      inject: [SERVICE_CONFIG, PAYMENT_WORK_RUNNERS.REVALIDATE, PAYMENT_WORK_RUNNERS.RESOLVE],
    },
    {
      provide: VerifyOtpHandler,
      useFactory: (unitOfWork: PaymentAuthorizationUnitOfWork, config: BankingConfig) =>
        new VerifyOtpHandler(unitOfWork, config.OTP_ATTEMPT_LIMIT),
      inject: [PAYMENT_AUTHORIZATION_UOW_PORT, SERVICE_CONFIG],
    },
  ],
})
export class PaymentsModule {}
