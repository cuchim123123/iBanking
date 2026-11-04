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

@Module({
  imports: [CustomersModule, TuitionLookupModule],
  controllers: [PaymentController],
  providers: [
    PaymentStore, PaymentStatusDao, OtpMailer,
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
