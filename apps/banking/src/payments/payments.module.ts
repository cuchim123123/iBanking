import { Module } from '@nestjs/common';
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
  SendReceiptCommand,
  SendReceiptHandler,
  VerifyOtpHandler,
} from './application/commands';
import {
  PAYMENT_AUTHORIZATION_UOW_PORT,
  type PaymentAuthorizationUnitOfWork,
} from './application/ports/payment-authorization-unit-of-work.port';
import {
  PAYMENT_HISTORY_READ_PORT,
  type PaymentHistoryReadPort,
} from './application/ports/payment-history-read.port';
import {
  PAYMENT_STATUS_READ_PORT,
  type PaymentStatusReadPort,
} from './application/ports/payment-status-read.port';
import {
  OTP_MAIL_PORT,
  PAYMENT_INITIATION_PORT,
  type OtpMailPort,
  type PaymentInitiationPort,
} from './application/ports/payment.ports';
import {
  FINALIZATION_UOW_PORT,
  PAYMENT_DISPATCH_PORT,
  PAYMENT_HOLD_PORT,
  RECEIPT_MAIL_PORT,
  RECEIPT_READ_PORT,
  UNIVERSITY_SETTLEMENT_PORT,
  type PaymentDispatchPort,
  type PaymentFinalizationUnitOfWork,
  type PaymentHoldPort,
  type ReceiptMailPort,
  type ReceiptReadPort,
  type UniversitySettlementPort,
} from './application/ports/settlement.ports';
import { PaymentHistoryHandler } from './application/queries/payment-history.handler';
import { PaymentStatusHandler } from './application/queries/payment-status.handler';
import { OtpMailer } from './infrastructure/otp-mailer';
import { PaymentHistoryDao } from './infrastructure/payment-history.dao';
import { PaymentStatusDao } from './infrastructure/payment-status.dao';
import { PaymentAdapter } from './infrastructure/payment.adapter';
import { PostgresPaymentAuthorizationUnitOfWork } from './infrastructure/postgres-payment-authorization.unit-of-work';
import { SettlementAdapter } from './infrastructure/settlement.adapter';
import { UniversitySettlementClient } from './infrastructure/university-settlement.client';
import { PaymentController } from './interfaces/http/payment.controller';
import { UniversityCallbackController } from './interfaces/http/university-callback.controller';
import { UniversityCallbackGuard } from './interfaces/http/university-callback.guard';

type WorkerDependencies = {
  holds: PaymentHoldPort;
  dispatches: PaymentDispatchPort;
  receipts: ReceiptReadPort;
  university: UniversitySettlementPort;
  mail: ReceiptMailPort;
  finalize: FinalizePaymentHandler;
};

const workHandlers = {
  REVALIDATE: ({ holds, university }: WorkerDependencies) => {
    const handler = new RevalidatePaymentHandler(holds, university);
    return ({ payment_id }: WorkItem) => handler.execute(new RevalidatePaymentCommand(payment_id));
  },
  RESOLVE: ({ dispatches, university, finalize }: WorkerDependencies) => {
    const handler = new ResolvePaymentHandler(dispatches, university, finalize);
    return ({ payment_id }: WorkItem) => handler.execute(new ResolvePaymentCommand(payment_id));
  },
  RECEIPT: ({ receipts, mail }: WorkerDependencies) => {
    const handler = new SendReceiptHandler(receipts, mail);
    return ({ payment_id }: WorkItem) => handler.execute(new SendReceiptCommand(payment_id));
  },
} satisfies Record<
  string,
  (dependencies: WorkerDependencies) => (item: WorkItem) => Promise<WorkResult>
>;

@Module({
  imports: [CustomersModule, TuitionLookupModule],
  controllers: [PaymentController, UniversityCallbackController],
  providers: [
    PaymentAdapter,
    PaymentStatusDao,
    PaymentHistoryDao,
    OtpMailer,
    SettlementAdapter,
    UniversitySettlementClient,
    PostgresPaymentAuthorizationUnitOfWork,
    UniversityCallbackGuard,
    { provide: PAYMENT_HOLD_PORT, useExisting: SettlementAdapter },
    { provide: PAYMENT_DISPATCH_PORT, useExisting: SettlementAdapter },
    { provide: RECEIPT_READ_PORT, useExisting: SettlementAdapter },
    { provide: FINALIZATION_UOW_PORT, useExisting: SettlementAdapter },
    { provide: UNIVERSITY_SETTLEMENT_PORT, useExisting: UniversitySettlementClient },
    { provide: RECEIPT_MAIL_PORT, useExisting: OtpMailer },
    { provide: PAYMENT_INITIATION_PORT, useExisting: PaymentAdapter },
    { provide: OTP_MAIL_PORT, useExisting: OtpMailer },
    {
      provide: PAYMENT_AUTHORIZATION_UOW_PORT,
      useExisting: PostgresPaymentAuthorizationUnitOfWork,
    },
    { provide: PAYMENT_HISTORY_READ_PORT, useExisting: PaymentHistoryDao },
    { provide: PAYMENT_STATUS_READ_PORT, useExisting: PaymentStatusDao },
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
    ...Object.entries(workHandlers).map(([operation, createHandler]) => ({
      provide: Symbol(operation),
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
        return new WorkRunner(
          db,
          config,
          'outbox',
          [operation],
          createHandler({ holds, dispatches, receipts, university, mail, finalize }),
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
        store: PaymentInitiationPort,
        tuition: TuitionReadPort,
        mail: OtpMailPort,
        config: BankingConfig,
      ) =>
        new InitiatePaymentHandler(
          store,
          tuition,
          mail,
          PAYMENT_TERMS_VERSION,
          config.OTP_ISSUANCE_LIMIT,
        ),
      inject: [PAYMENT_INITIATION_PORT, TUITION_READ_PORT, OTP_MAIL_PORT, SERVICE_CONFIG],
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
