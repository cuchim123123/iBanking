import { Module } from '@nestjs/common';
import { PAYMENT_TERMS_VERSION } from '../../../../packages/contracts/payment-terms';
import { CustomersModule } from '../customers/customers.module';
import { TuitionLookupModule } from '../tuition-lookup/tuition-lookup.module';
import { UniversityTuitionClient } from '../tuition-lookup/infrastructure/university-tuition.client';
import { InitiatePaymentHandler } from './application/commands/initiate-payment.handler';
import { VerifyOtpHandler } from './application/commands/verify-otp.handler';
import { PaymentStatusHandler } from './application/queries/payment-status.handler';
import { OtpMailer } from './infrastructure/otp-mailer';
import { PaymentStatusDao } from './infrastructure/payment-status.dao';
import { PaymentStore } from './infrastructure/payment.store';
import { PaymentController } from './interfaces/http/payment.controller';

import { SERVICE_CONFIG, type BankingConfig } from '../../../../packages/runtime/config';
import { Postgres } from '../../../../packages/runtime/postgres';
import { WorkRunner } from '../../../../packages/runtime/work-runner';
import { SettlementWorkHandler } from './application/commands/settlement-work.handler';
import { ReceiveUniversityOutcomeHandler } from './application/commands/receive-university-outcome.handler';
import { PaymentHistoryHandler } from './application/queries/payment-history.handler';
import { PaymentHistoryDao } from './infrastructure/payment-history.dao';
import { SettlementStore } from './infrastructure/settlement.store';
import { UniversitySettlementClient } from './infrastructure/university-settlement.client';
import { UniversityCallbackController } from './interfaces/http/university-callback.controller';

@Module({
  imports: [CustomersModule, TuitionLookupModule],
  controllers: [PaymentController, UniversityCallbackController],
  providers: [
    PaymentStore, PaymentStatusDao, OtpMailer, SettlementStore, UniversitySettlementClient, PaymentHistoryDao,
    {
      provide: ReceiveUniversityOutcomeHandler,
      useFactory: (store: SettlementStore) => new ReceiveUniversityOutcomeHandler(store),
      inject: [SettlementStore],
    },
    {
      provide: PaymentHistoryHandler,
      useFactory: (dao: PaymentHistoryDao) => new PaymentHistoryHandler(dao),
      inject: [PaymentHistoryDao],
    },
    ...(['REVALIDATE', 'RESOLVE', 'RECEIPT'] as const).map(operation => ({
      provide: Symbol(operation),
      useFactory: (db: Postgres, config: BankingConfig, store: SettlementStore,
        university: UniversitySettlementClient, mail: OtpMailer) => {
        const handler = new SettlementWorkHandler(store, university, mail);
        return new WorkRunner(db, config, 'outbox', [operation], item => handler.execute(item));
      },
      inject: [Postgres, SERVICE_CONFIG, SettlementStore, UniversitySettlementClient, OtpMailer],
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
      useFactory: (store: PaymentStore) => new VerifyOtpHandler(store),
      inject: [PaymentStore],
    },
  ],
})
export class PaymentsModule {}
