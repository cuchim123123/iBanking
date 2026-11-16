import { Module, type DynamicModule } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { ProcessEmailJobHandler } from '../payments/application/commands/process-email-job/process-email-job.handler';
import {
  RECEIPT_READ_PORT,
  type ReceiptReadPort,
} from '../payments/application/ports/dao/receipt-read.dao.port';
import {
  EMAIL_DELIVERY_TRACKING_PORT,
  type EmailDeliveryTrackingPort,
} from '../payments/application/ports/external/email-delivery-tracking.port';
import {
  OTP_MAIL_PORT,
  type OtpMailPort,
} from '../payments/application/ports/external/otp-mail.port';
import {
  RECEIPT_MAIL_PORT,
  type ReceiptMailPort,
} from '../payments/application/ports/external/receipt-mail.port';
import {
  OTP_DELIVERY_UOW_PORT,
  type OtpDeliveryUnitOfWork,
} from '../payments/application/ports/transactions/otp-delivery.unit-of-work.port';
import { NotificationWorkerRunner } from '../payments/infrastructure/messaging/kafka/notification-worker.runner';
import { SmtpMailAdapter } from '../payments/infrastructure/messaging/smtp-mail.adapter';
import { PostgresReceiptDao } from '../payments/infrastructure/persistence/dao/postgres-receipt.dao';
import { PostgresEmailDeliveryTrackingRepository } from '../payments/infrastructure/persistence/repositories/postgres-email-delivery-tracking.repository';
import { PostgresOtpDeliveryUnitOfWork } from '../payments/infrastructure/persistence/transactions/postgres-otp-delivery.unit-of-work';
import { WORKER_READINESS_CHECK, WorkerHealthController } from './worker-health.controller';

@Module({
  controllers: [WorkerHealthController],
  providers: [
    PostgresOtpDeliveryUnitOfWork,
    PostgresReceiptDao,
    PostgresEmailDeliveryTrackingRepository,
    SmtpMailAdapter,
    { provide: OTP_DELIVERY_UOW_PORT, useExisting: PostgresOtpDeliveryUnitOfWork },
    { provide: RECEIPT_READ_PORT, useExisting: PostgresReceiptDao },
    {
      provide: EMAIL_DELIVERY_TRACKING_PORT,
      useExisting: PostgresEmailDeliveryTrackingRepository,
    },
    { provide: OTP_MAIL_PORT, useExisting: SmtpMailAdapter },
    { provide: RECEIPT_MAIL_PORT, useExisting: SmtpMailAdapter },
    {
      provide: ProcessEmailJobHandler,
      useFactory: (
        deliveries: OtpDeliveryUnitOfWork,
        receipts: ReceiptReadPort,
        otpMail: OtpMailPort,
        receiptMail: ReceiptMailPort,
        tracking: EmailDeliveryTrackingPort,
      ) => new ProcessEmailJobHandler(deliveries, receipts, otpMail, receiptMail, tracking),
      inject: [
        OTP_DELIVERY_UOW_PORT,
        RECEIPT_READ_PORT,
        OTP_MAIL_PORT,
        RECEIPT_MAIL_PORT,
        EMAIL_DELIVERY_TRACKING_PORT,
      ],
    },
    {
      provide: NotificationWorkerRunner,
      useFactory: (config: BankingConfig, handler: ProcessEmailJobHandler) =>
        new NotificationWorkerRunner(config, handler),
      inject: [SERVICE_CONFIG, ProcessEmailJobHandler],
    },
    {
      provide: WORKER_READINESS_CHECK,
      useFactory: (runner: NotificationWorkerRunner) => () => runner.isReady(),
      inject: [NotificationWorkerRunner],
    },
  ],
})
export class NotificationWorkerModule {
  static register(config: BankingConfig): DynamicModule {
    return {
      module: NotificationWorkerModule,
      imports: [RuntimeModule.register(config)],
    };
  }
}
