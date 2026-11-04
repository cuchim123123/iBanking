import { Module } from '@nestjs/common';
import { PAYMENT_TERMS_VERSION } from '../../../../packages/contracts/payment-terms';
import { CustomersModule } from '../customers/customers.module';
import { TuitionLookupModule } from '../tuition-lookup/tuition-lookup.module';
import { UniversityTuitionClient } from '../tuition-lookup/infrastructure/university-tuition.client';
import { InitiatePaymentHandler } from './application/commands/initiate-payment/initiate-payment.handler';
import { VerifyOtpHandler } from './application/commands/verify-otp/verify-otp.handler';
import { FinalizePaymentHandler } from './application/commands/finalize-payment/finalize-payment.handler';
import { PaymentStatusHandler } from './application/queries/payment-status.handler';
import { OtpMailer } from './infrastructure/otp-mailer';
import { PaymentStatusDao } from './infrastructure/payment-status.dao';
import { PaymentStore } from './infrastructure/payment.store';
import { PaymentController } from './interfaces/http/payment.controller';

import { SERVICE_CONFIG, type BankingConfig } from '../../../../packages/runtime/config';
import { Postgres } from '../../../../packages/runtime/postgres';
import { WorkRunner, type WorkItem, type WorkResult } from '../../../../packages/runtime/work-runner';
import { ReceiveUniversityOutcomeHandler } from './application/commands/receive-university-outcome/receive-university-outcome.handler';
import { RevalidatePaymentCommand } from './application/commands/revalidate-payment/revalidate-payment.command';
import { RevalidatePaymentHandler } from './application/commands/revalidate-payment/revalidate-payment.handler';
import { ResolvePaymentCommand } from './application/commands/resolve-payment/resolve-payment.command';
import { ResolvePaymentHandler } from './application/commands/resolve-payment/resolve-payment.handler';
import { SendReceiptCommand } from './application/commands/send-receipt/send-receipt.command';
import { SendReceiptHandler } from './application/commands/send-receipt/send-receipt.handler';
import { PaymentHistoryHandler } from './application/queries/payment-history.handler';
import { PaymentHistoryDao } from './infrastructure/payment-history.dao';
import { SettlementStore } from './infrastructure/settlement.store';
import { UniversitySettlementClient } from './infrastructure/university-settlement.client';
import { UniversityCallbackController } from './interfaces/http/university-callback.controller';
import { PostgresPaymentAuthorizationUnitOfWork } from './infrastructure/postgres-payment-authorization.unit-of-work';

type WorkerDependencies = { store: SettlementStore; university: UniversitySettlementClient; mail: OtpMailer; finalize: FinalizePaymentHandler };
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
} satisfies Record<string, (dependencies: WorkerDependencies) => (item: WorkItem) => Promise<WorkResult>>;

@Module({
  imports: [CustomersModule, TuitionLookupModule],
  controllers: [PaymentController, UniversityCallbackController],
  providers: [
    PaymentStore, PaymentStatusDao, OtpMailer, SettlementStore, UniversitySettlementClient, PaymentHistoryDao,
    PostgresPaymentAuthorizationUnitOfWork,
    {
      provide: FinalizePaymentHandler,
      useFactory: (store: SettlementStore, config: BankingConfig) => new FinalizePaymentHandler(store, config.PARTNER_BANK_ID),
      inject: [SettlementStore, SERVICE_CONFIG],
    },
    {
      provide: ReceiveUniversityOutcomeHandler,
      useFactory: (finalize: FinalizePaymentHandler) => new ReceiveUniversityOutcomeHandler(finalize),
      inject: [FinalizePaymentHandler],
    },
    {
      provide: PaymentHistoryHandler,
      useFactory: (dao: PaymentHistoryDao) => new PaymentHistoryHandler(dao),
      inject: [PaymentHistoryDao],
    },
    ...Object.entries(workHandlers).map(([operation, createHandler]) => ({
      provide: Symbol(operation),
      useFactory: (db: Postgres, config: BankingConfig, store: SettlementStore,
        university: UniversitySettlementClient, mail: OtpMailer, finalize: FinalizePaymentHandler) => {
        return new WorkRunner(db, config, 'outbox', [operation], createHandler({ store, university, mail, finalize }));
      },
      inject: [Postgres, SERVICE_CONFIG, SettlementStore, UniversitySettlementClient, OtpMailer, FinalizePaymentHandler],
    })),
    {
      provide: PaymentStatusHandler,
      useFactory: (statuses: PaymentStatusDao) => new PaymentStatusHandler(statuses),
      inject: [PaymentStatusDao],
    },
    {
      provide: InitiatePaymentHandler,
      useFactory: (store: PaymentStore, tuition: UniversityTuitionClient, mail: OtpMailer) =>
        new InitiatePaymentHandler(store, tuition, mail, PAYMENT_TERMS_VERSION),
      inject: [PaymentStore, UniversityTuitionClient, OtpMailer],
    },
    {
      provide: VerifyOtpHandler,
      useFactory: (unitOfWork: PostgresPaymentAuthorizationUnitOfWork, config: BankingConfig) =>
        new VerifyOtpHandler(unitOfWork, config.OTP_ATTEMPT_LIMIT),
      inject: [PostgresPaymentAuthorizationUnitOfWork, SERVICE_CONFIG],
    },
  ],
})
export class PaymentsModule {}
