import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { type NotificationConfig, SERVICE_CONFIG } from '@ibanking/runtime';
import { MAIL_SENDER_PORT, type MailSenderPort } from './application/ports/mail-sender.port';
import {
  NOTIFICATION_UOW_PORT,
  type NotificationUnitOfWorkPort,
} from './application/ports/notification-unit-of-work.port';
import {
  VERIFICATION_CLIENT_PORT,
  type VerificationClientPort,
} from './application/ports/verification-client.port';
import { ProcessEmailJobHandler } from './application/commands/process-email-job/process-email-job.handler';
import { SmtpMailAdapter } from './infrastructure/email/smtp-mail.adapter';
import { GrpcVerificationAdapter } from './infrastructure/grpc/grpc-verification.adapter';
import { NotificationKafkaRunner } from './infrastructure/messaging/notification-kafka.runner';
import { PostgresNotificationUnitOfWork } from './infrastructure/persistence/postgres-notification.unit-of-work';

export interface NotificationModuleOptions {
  pool: Pool;
  config: NotificationConfig;
}

@Module({})
export class NotificationModule {
  static register(options: NotificationModuleOptions): DynamicModule {
    return {
      module: NotificationModule,
      providers: [
        {
          provide: Pool,
          useValue: options.pool,
        },
        {
          provide: SERVICE_CONFIG,
          useValue: options.config,
        },
        {
          provide: NOTIFICATION_UOW_PORT,
          useFactory: () => new PostgresNotificationUnitOfWork(options.pool, options.config),
        },
        {
          provide: MAIL_SENDER_PORT,
          useFactory: () => {
            return new SmtpMailAdapter({
              host: options.config.SMTP_HOST,
              port: options.config.SMTP_PORT,
              timeoutMs: options.config.SMTP_TIMEOUT_MS,
              from: options.config.SMTP_FROM,
              user: options.config.SMTP_USER,
              pass: options.config.SMTP_PASS,
            });
          },
        },
        {
          provide: VERIFICATION_CLIENT_PORT,
          useFactory: () => {
            return new GrpcVerificationAdapter(options.config.VERIFICATION_SERVICE_GRPC, {
              serviceId: 'notification-service',
              token: options.config.INTERNAL_GRPC_TOKEN,
            });
          },
        },
        {
          provide: ProcessEmailJobHandler,
          useFactory: (
            uow: NotificationUnitOfWorkPort,
            mailSender: MailSenderPort,
            verificationClient: VerificationClientPort,
          ) =>
            new ProcessEmailJobHandler(
              uow,
              mailSender,
              verificationClient,
              options.config.EMAIL_DELIVERY_LEASE_MS,
            ),
          inject: [NOTIFICATION_UOW_PORT, MAIL_SENDER_PORT, VERIFICATION_CLIENT_PORT],
        },
        {
          provide: NotificationKafkaRunner,
          useFactory: (handler: ProcessEmailJobHandler) => {
            return new NotificationKafkaRunner(options.config, handler);
          },
          inject: [ProcessEmailJobHandler],
        },
      ],
      exports: [ProcessEmailJobHandler, NotificationKafkaRunner],
    };
  }
}
