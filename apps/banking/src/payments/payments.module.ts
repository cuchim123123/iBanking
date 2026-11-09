import { Module } from '@nestjs/common';
import { PAYMENT_TERMS_VERSION } from '@ibanking/contracts/payment-terms';
import { CustomersModule } from '../customers/customers.module';
import { TuitionLookupModule } from '../tuition-lookup/tuition-lookup.module';
import { TUITION_READ_PORT, type TuitionReadPort } from '../tuition-lookup/application/ports/tuition-read.port';
import {
  InitiatePaymentHandler,
  VerifyOtpHandler,
  FinalizePaymentHandler,
  ReceiveUniversityOutcomeHandler,
  RevalidatePaymentCommand,
  RevalidatePaymentHandler,
  ResolvePaymentCommand,
  ResolvePaymentHandler,
  SendReceiptCommand,
  SendReceiptHandler,
} from './application/commands';
import { PaymentStatusHandler } from './application/queries/payment-status.handler';
import { OtpMailer } from './infrastructure/otp-mailer';
import { PaymentStatusDao } from './infrastructure/payment-status.dao';
import { PaymentAdapter } from './infrastructure/payment.adapter';
import { PaymentController } from './interfaces/http/payment.controller';

import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { WorkRunner, type WorkItem, type WorkResult } from '@ibanking/runtime/work-runner';
import { PaymentHistoryHandler } from './application/queries/payment-history.handler';
import { PaymentHistoryDao } from './infrastructure/payment-history.dao';
import { SettlementAdapter } from './infrastructure/settlement.adapter';
import { LedgerPostingAdapter } from './infrastructure/ledger-posting.adapter';
import { UniversitySettlementClient } from './infrastructure/university-settlement.client';
import { UniversityCallbackController } from './interfaces/http/university-callback.controller';
import { PostgresPaymentAuthorizationUnitOfWork } from './infrastructure/postgres-payment-authorization.unit-of-work';
import {
  FINALIZATION_UOW_PORT,
  RECEIPT_MAIL_PORT,
  SETTLEMENT_PORT,
  UNIVERSITY_SETTLEMENT_PORT,
  type PaymentFinalizationUnitOfWork,
  type ReceiptMailPort,
  type SettlementPort,
  type UniversitySettlementPort,
} from './application/ports/settlement.ports';
import {
  OTP_MAIL_PORT,
  PAYMENT_INITIATION_PORT,
  type OtpMailPort,
  type PaymentInitiationPort,
} from './application/ports/payment.ports';
import {
  PAYMENT_AUTHORIZATION_UOW_PORT,
  type PaymentAuthorizationUnitOfWork,
} from './application/ports/payment-authorization-unit-of-work.port';

type WorkerDependencies = {
  store: SettlementPort;
  university: UniversitySettlementPort;
  mail: ReceiptMailPort;
  finalize: FinalizePaymentHandler;
};
const workHandlers = {
  REVALIDATE: ({ store, university }: WorkerDependencies) => {
    const handler = new RevalidatePaymentHandler(store, university);
    return ({ payment_id }: WorkItem) => handler.execute(new RevalidatePaymentCommand(payment_id));
  },
  RESOLVE: ({ store, university, finalize }: WorkerDependencies) => {
    const handler = new ResolvePaymentHandler(store, university, finalize);
    return ({ payment_id }: WorkItem) => handler.execute(new ResolvePaymentCommand(payment_id));
  },
  RECEIPT: ({ store, mail }: WorkerDependencies) => {
    const handler = new SendReceiptHandler(store, mail);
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
    OtpMailer,
    LedgerPostingAdapter,
    SettlementAdapter,
    UniversitySettlementClient,
    PaymentHistoryDao,
    PostgresPaymentAuthorizationUnitOfWork,
    { provide: SETTLEMENT_PORT, useExisting: SettlementAdapter },
    { provide: FINALIZATION_UOW_PORT, useExisting: SettlementAdapter },
    { provide: UNIVERSITY_SETTLEMENT_PORT, useExisting: UniversitySettlementClient },
    { provide: RECEIPT_MAIL_PORT, useExisting: OtpMailer },
    { provide: PAYMENT_INITIATION_PORT, useExisting: PaymentAdapter },
    { provide: OTP_MAIL_PORT, useExisting: OtpMailer },
    { provide: PAYMENT_AUTHORIZATION_UOW_PORT, useExisting: PostgresPaymentAuthorizationUnitOfWork },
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
      useFactory: (dao: PaymentHistoryDao) => new PaymentHistoryHandler(dao),
      inject: [PaymentHistoryDao],
    },
    ...Object.entries(workHandlers).map(([operation, createHandler]) => ({
      provide: Symbol(operation),
      useFactory: (
        db: Postgres,
        config: BankingConfig,
        store: SettlementAdapter,
        university: UniversitySettlementClient,
        mail: OtpMailer,
        finalize: FinalizePaymentHandler,
      ) => {
        return new WorkRunner(
          db,
          config,
          'outbox',
          [operation],
          createHandler({ store, university, mail, finalize }),
        );
      },
      inject: [
        Postgres,
        SERVICE_CONFIG,
        SettlementAdapter,
        UniversitySettlementClient,
        OtpMailer,
        FinalizePaymentHandler,
      ],
    })),
    {
      provide: PaymentStatusHandler,
      useFactory: (statuses: PaymentStatusDao) => new PaymentStatusHandler(statuses),
      inject: [PaymentStatusDao],
    },
    {
      provide: InitiatePaymentHandler,
      useFactory: (store: PaymentInitiationPort, tuition: TuitionReadPort, mail: OtpMailPort) =>
        new InitiatePaymentHandler(store, tuition, mail, PAYMENT_TERMS_VERSION),
      inject: [PAYMENT_INITIATION_PORT, TUITION_READ_PORT, OTP_MAIL_PORT],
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
