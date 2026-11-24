import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { SERVICE_CONFIG, type PaymentConfig } from '@ibanking/runtime/config';
import { pingRedis, type RedisClient } from '@ibanking/runtime/redis';
import {
  HEALTH_READINESS_CHECK,
  ServiceHealthController,
} from '@ibanking/runtime/health.controller';
import {
  ACCOUNT_CLIENT_PORT,
  CONSUMER_INBOX_PORT,
  LEDGER_CLIENT_PORT,
  OBLIGATION_GUARD_REPOSITORY_PORT,
  OTP_RATE_LIMITER_PORT,
  PAYMENT_OPERATIONS_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_STATUS_READ_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  SAGA_WAKEUP_LISTENER_PORT,
  SAGA_WAKEUP_PORT,
  UNIVERSITY_CLIENT_PORT,
  UNIVERSITY_INBOX_PORT,
  VERIFICATION_CLIENT_PORT,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentStatusReadPort,
  type SagaWakeUpListenerPort,
  type SagaWakeUpPort,
} from './application/ports/payment.ports';
import { InitiatePaymentHandler } from './application/commands/initiate-payment/initiate-payment.handler';
import { ProcessSagaReplyHandler } from './application/commands/process-saga-reply/process-saga-reply.handler';
import { ProcessVerificationEventHandler } from './application/commands/process-verification-event/process-verification-event.handler';
import { ReissueOtpHandler } from './application/commands/reissue-otp/reissue-otp.handler';
import { VerifyOtpHandler } from './application/commands/verify-otp/verify-otp.handler';
import { ReceiveUniversityOutcomeHandler } from './application/commands/receive-university-outcome/receive-university-outcome.handler';
import { AuthoritativePaymentQueries } from './application/queries/authoritative-payment/authoritative-payment.queries';
import { LookupStudentTuitionHandler } from './application/queries/lookup-student-tuition/lookup-student-tuition.handler';
import { PaymentStatusHandler } from './application/queries/payment-status.handler';
import { PaymentSagaOrchestrator } from './application/saga/payment-saga.orchestrator';
import { PaymentSagaRunner } from './application/saga/payment-saga.runner';
import { PostgresPaymentRepository } from './infrastructure/persistence/postgres-payment.repository';
import { PostgresObligationGuardRepository } from './infrastructure/persistence/postgres-obligation-guard.repository';
import { PostgresPaymentSagaRepository } from './infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresPaymentOperationsRepository } from './infrastructure/persistence/postgres-payment-operations.repository';
import { PostgresPaymentOutboxRepository } from './infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresPaymentUnitOfWork } from './infrastructure/persistence/postgres-payment.unit-of-work';
import { PostgresPaymentStatusDao } from './infrastructure/persistence/postgres-payment-status.dao';
import { PostgresConsumerInboxRepository } from './infrastructure/persistence/postgres-consumer-inbox.repository';
import { PostgresUniversityInboxRepository } from './infrastructure/persistence/postgres-university-inbox.repository';
import { RedisOtpRateLimiterAdapter } from './infrastructure/redis/redis-otp-rate-limiter.adapter';
import { GrpcAccountClientAdapter } from './infrastructure/clients/grpc-account-client.adapter';
import { GrpcVerificationClientAdapter } from './infrastructure/clients/grpc-verification-client.adapter';
import { GrpcLedgerClientAdapter } from './infrastructure/clients/grpc-ledger-client.adapter';
import { HttpUniversityClientAdapter } from './infrastructure/clients/http-university-client.adapter';
import { UNIVERSITY_GATEWAY_PORT } from './application/ports/university-gateway.port';
import { HttpUniversityGatewayAdapter } from './infrastructure/acl/university/adapters/http-university-gateway.adapter';
import { PostgresSagaWakeUpAdapter } from './infrastructure/messaging/postgres-saga-wakeup.adapter';
import { SagaCommandDispatcher } from './application/saga/saga-command.dispatcher';
import { UniversityDispatchRunner } from './application/saga/university-dispatch.runner';
import { PaymentSagaReplyConsumer } from './presentation/messaging/payment-saga-reply.consumer';
import { VerificationEventConsumer } from './presentation/messaging/verification-event.consumer';
import { PaymentController } from './presentation/http/payment.controller';
import { UniversityCallbackController } from './presentation/http/university-callback.controller';
import { TuitionLookupController } from './presentation/http/tuition-lookup.controller';
import { PaymentGrpcController } from './presentation/grpc/payment-grpc.controller';
import { JwtAuthGuard } from './presentation/http/jwt-auth.guard';
import { UniversityCallbackGuard } from './presentation/http/university-callback.guard';

export interface PaymentModuleOptions {
  pool: Pool;
  redis: RedisClient;
  config: PaymentConfig;
}

@Module({})
export class PaymentModule {
  static register(options: PaymentModuleOptions): DynamicModule {
    return {
      module: PaymentModule,
      controllers: [
        PaymentController,
        UniversityCallbackController,
        TuitionLookupController,
        ServiceHealthController,
      ],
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
          provide: HEALTH_READINESS_CHECK,
          useValue: async () => {
            await Promise.all([options.pool.query('SELECT 1'), pingRedis(options.redis)]);
          },
        },
        {
          provide: PAYMENT_UNIT_OF_WORK_PORT,
          useFactory: () => new PostgresPaymentUnitOfWork(options.pool),
        },
        {
          provide: PAYMENT_REPOSITORY_PORT,
          useFactory: () => new PostgresPaymentRepository(options.pool),
        },
        {
          provide: OBLIGATION_GUARD_REPOSITORY_PORT,
          useFactory: () => new PostgresObligationGuardRepository(options.pool),
        },
        {
          provide: PAYMENT_SAGA_REPOSITORY_PORT,
          useFactory: () => new PostgresPaymentSagaRepository(options.pool),
        },
        {
          provide: PAYMENT_OPERATIONS_PORT,
          useFactory: () => new PostgresPaymentOperationsRepository(options.pool),
        },
        {
          provide: PAYMENT_OUTBOX_PORT,
          useClass: PostgresPaymentOutboxRepository,
        },
        {
          provide: PAYMENT_STATUS_READ_PORT,
          useFactory: () => new PostgresPaymentStatusDao(options.pool),
        },
        {
          provide: CONSUMER_INBOX_PORT,
          useFactory: () => new PostgresConsumerInboxRepository(options.pool),
        },
        {
          provide: UNIVERSITY_INBOX_PORT,
          useFactory: () => new PostgresUniversityInboxRepository(options.pool),
        },
        {
          provide: ACCOUNT_CLIENT_PORT,
          useFactory: () =>
            new GrpcAccountClientAdapter(options.config.ACCOUNT_SERVICE_GRPC, {
              serviceId: 'payment-service',
              token: options.config.INTERNAL_GRPC_TOKEN,
            }),
        },
        {
          provide: VERIFICATION_CLIENT_PORT,
          useFactory: () =>
            new GrpcVerificationClientAdapter(options.config.VERIFICATION_SERVICE_GRPC, {
              serviceId: 'payment-service',
              token: options.config.INTERNAL_GRPC_TOKEN,
            }),
        },
        {
          provide: LEDGER_CLIENT_PORT,
          useFactory: () =>
            new GrpcLedgerClientAdapter(options.config.LEDGER_SERVICE_GRPC, {
              serviceId: 'payment-service',
              token: options.config.INTERNAL_GRPC_TOKEN,
            }),
        },
        {
          provide: UNIVERSITY_CLIENT_PORT,
          useFactory: () =>
            new HttpUniversityClientAdapter(
              options.config.TUITION_BASE_URL,
              options.config.PARTNER_BANK_ID,
              options.config.BANK_PARTNER_TOKEN,
              options.config.TUITION_TIMEOUT_MS,
              options.config.TUITION_MAX_CONNECTIONS,
            ),
        },
        {
          provide: PostgresSagaWakeUpAdapter,
          useFactory: () => new PostgresSagaWakeUpAdapter(options.pool),
        },
        {
          provide: SAGA_WAKEUP_PORT,
          useExisting: PostgresSagaWakeUpAdapter,
        },
        {
          provide: SAGA_WAKEUP_LISTENER_PORT,
          useExisting: PostgresSagaWakeUpAdapter,
        },
        {
          provide: UNIVERSITY_GATEWAY_PORT,
          useClass: HttpUniversityGatewayAdapter,
        },
        {
          provide: SagaCommandDispatcher,
          useFactory: (outbox: PaymentOutboxPort) => new SagaCommandDispatcher(outbox),
          inject: [PAYMENT_OUTBOX_PORT],
        },
        {
          provide: UniversityDispatchRunner,
          useFactory: (paymentRepo, sagaRepo, uow, gateway, dispatcher, outbox) =>
            new UniversityDispatchRunner(
              paymentRepo,
              sagaRepo,
              uow,
              gateway,
              dispatcher,
              options.config.TUITION_WINDOW_SECONDS,
              options.config.SAGA_MAX_ATTEMPTS,
              outbox,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            UNIVERSITY_GATEWAY_PORT,
            SagaCommandDispatcher,
            PAYMENT_OUTBOX_PORT,
          ],
        },
        {
          provide: ProcessSagaReplyHandler,
          useFactory: (
            paymentRepo,
            sagaRepo,
            guardRepo,
            outbox,
            uow,
            inbox,
            dispatcher,
            sagaWakeUp: SagaWakeUpPort,
          ) =>
            new ProcessSagaReplyHandler(
              paymentRepo,
              sagaRepo,
              guardRepo,
              outbox,
              uow,
              inbox,
              dispatcher,
              options.config.PARTNER_BANK_ID,
              options.config.TUITION_WINDOW_SECONDS,
              sagaWakeUp,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            OBLIGATION_GUARD_REPOSITORY_PORT,
            PAYMENT_OUTBOX_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            CONSUMER_INBOX_PORT,
            SagaCommandDispatcher,
            SAGA_WAKEUP_PORT,
          ],
        },
        {
          provide: PaymentSagaReplyConsumer,
          useFactory: (handler: ProcessSagaReplyHandler) => new PaymentSagaReplyConsumer(handler),
          inject: [ProcessSagaReplyHandler],
        },
        JwtAuthGuard,
        UniversityCallbackGuard,
        // Orchestrator
        {
          provide: PaymentSagaOrchestrator,
          useFactory: (
            paymentRepo,
            guardRepo,
            sagaRepo,
            outbox,
            uow,
            accountClient,
            ledgerClient,
            univClient,
            commandDispatcher,
          ) =>
            new PaymentSagaOrchestrator(
              paymentRepo,
              guardRepo,
              sagaRepo,
              outbox,
              uow,
              accountClient,
              ledgerClient,
              univClient,
              options.config.PARTNER_BANK_ID,
              options.config.TUITION_WINDOW_SECONDS,
              commandDispatcher,
              options.config.SAGA_MAX_ATTEMPTS,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            OBLIGATION_GUARD_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_OUTBOX_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            ACCOUNT_CLIENT_PORT,
            LEDGER_CLIENT_PORT,
            UNIVERSITY_CLIENT_PORT,
            SagaCommandDispatcher,
          ],
        },
        // Runner
        {
          provide: PaymentSagaRunner,
          useFactory: (
            sagaRepo,
            uow,
            orchestrator,
            universityDispatchRunner,
            wakeUpListener: SagaWakeUpListenerPort,
          ) =>
            new PaymentSagaRunner(sagaRepo, uow, orchestrator, universityDispatchRunner, {
              pollIntervalMs: options.config.SAGA_POLL_INTERVAL_MS,
              leaseDurationMs: options.config.SAGA_LEASE_SECONDS * 1000,
              generalConcurrency: options.config.SAGA_WORKER_CONCURRENCY,
              universityConcurrency: options.config.SAGA_UNIVERSITY_CONCURRENCY,
              wakeUpListener,
            }),
          inject: [
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            PaymentSagaOrchestrator,
            UniversityDispatchRunner,
            SAGA_WAKEUP_LISTENER_PORT,
          ],
        },
        // Handlers
        {
          provide: OTP_RATE_LIMITER_PORT,
          useFactory: (paymentRepo: PaymentRepositoryPort) =>
            new RedisOtpRateLimiterAdapter(options.redis, paymentRepo),
          inject: [PAYMENT_REPOSITORY_PORT],
        },
        {
          provide: InitiatePaymentHandler,
          useFactory: (
            paymentRepo,
            guardRepo,
            sagaRepo,
            opsRepo,
            outbox,
            uow,
            accountClient,
            verifyClient,
            univClient,
            otpRateLimiter,
          ) =>
            new InitiatePaymentHandler(
              paymentRepo,
              guardRepo,
              sagaRepo,
              opsRepo,
              outbox,
              uow,
              accountClient,
              verifyClient,
              univClient,
              options.config.ACCEPTED_TERMS_VERSION,
              options.config.OTP_ISSUANCE_LIMIT,
              options.config.OTP_ISSUANCE_WINDOW_SECONDS,
              options.config.OTP_TTL_SECONDS,
              otpRateLimiter,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            OBLIGATION_GUARD_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_OPERATIONS_PORT,
            PAYMENT_OUTBOX_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            ACCOUNT_CLIENT_PORT,
            VERIFICATION_CLIENT_PORT,
            UNIVERSITY_CLIENT_PORT,
            OTP_RATE_LIMITER_PORT,
          ],
        },
        {
          provide: ReissueOtpHandler,
          useFactory: (paymentRepo, opsRepo, uow, verifyClient, otpRateLimiter) =>
            new ReissueOtpHandler(
              paymentRepo,
              opsRepo,
              uow,
              verifyClient,
              options.config.OTP_ISSUANCE_LIMIT,
              options.config.OTP_ISSUANCE_WINDOW_SECONDS,
              options.config.OTP_TTL_SECONDS,
              otpRateLimiter,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_OPERATIONS_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            VERIFICATION_CLIENT_PORT,
            OTP_RATE_LIMITER_PORT,
          ],
        },
        {
          provide: VerifyOtpHandler,
          useFactory: (
            paymentRepo,
            sagaRepo,
            opsRepo,
            outbox,
            uow,
            verifyClient,
            orchestrator,
            sagaWakeUp: SagaWakeUpPort,
          ) =>
            new VerifyOtpHandler(
              paymentRepo,
              sagaRepo,
              opsRepo,
              outbox,
              uow,
              verifyClient,
              orchestrator,
              options.config.OTP_HMAC_KEY,
              sagaWakeUp,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_OPERATIONS_PORT,
            PAYMENT_OUTBOX_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            VERIFICATION_CLIENT_PORT,
            PaymentSagaOrchestrator,
            SAGA_WAKEUP_PORT,
          ],
        },
        {
          provide: ReceiveUniversityOutcomeHandler,
          useFactory: (
            paymentRepo,
            sagaRepo,
            uow,
            universityInbox,
            orchestrator,
            commandDispatcher,
            sagaWakeUp: SagaWakeUpPort,
            outbox,
          ) =>
            new ReceiveUniversityOutcomeHandler(
              paymentRepo,
              sagaRepo,
              uow,
              universityInbox,
              orchestrator,
              options.config.PARTNER_BANK_ID,
              commandDispatcher,
              sagaWakeUp,
              outbox,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            UNIVERSITY_INBOX_PORT,
            PaymentSagaOrchestrator,
            SagaCommandDispatcher,
            SAGA_WAKEUP_PORT,
            PAYMENT_OUTBOX_PORT,
          ],
        },
        {
          provide: PaymentStatusHandler,
          useFactory: (statusReadDao: PaymentStatusReadPort) =>
            new PaymentStatusHandler(statusReadDao),
          inject: [PAYMENT_STATUS_READ_PORT],
        },
        {
          provide: LookupStudentTuitionHandler,
          useFactory: (univClient, paymentRepo) =>
            new LookupStudentTuitionHandler(univClient, paymentRepo),
          inject: [UNIVERSITY_CLIENT_PORT, PAYMENT_REPOSITORY_PORT],
        },
        {
          provide: AuthoritativePaymentQueries,
          useFactory: (paymentRepo, sagaRepo) =>
            new AuthoritativePaymentQueries(paymentRepo, sagaRepo),
          inject: [PAYMENT_REPOSITORY_PORT, PAYMENT_SAGA_REPOSITORY_PORT],
        },
        {
          provide: ProcessVerificationEventHandler,
          useFactory: (
            paymentRepo,
            sagaRepo,
            outbox,
            uow,
            inbox,
            sagaRunner,
            sagaWakeUp: SagaWakeUpPort,
          ) =>
            new ProcessVerificationEventHandler(
              paymentRepo,
              sagaRepo,
              outbox,
              uow,
              inbox,
              sagaRunner,
              sagaWakeUp,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_OUTBOX_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            CONSUMER_INBOX_PORT,
            PaymentSagaRunner,
            SAGA_WAKEUP_PORT,
          ],
        },
        {
          provide: VerificationEventConsumer,
          useFactory: (handler: ProcessVerificationEventHandler) =>
            new VerificationEventConsumer(handler),
          inject: [ProcessVerificationEventHandler],
        },
        PaymentGrpcController,
      ],
      exports: [
        UNIVERSITY_GATEWAY_PORT,
        SagaCommandDispatcher,
        UniversityDispatchRunner,
        ProcessSagaReplyHandler,
        PaymentSagaReplyConsumer,
        ProcessVerificationEventHandler,
        VerificationEventConsumer,
        PaymentSagaOrchestrator,
        PaymentSagaRunner,
        InitiatePaymentHandler,
        ReissueOtpHandler,
        VerifyOtpHandler,
        ReceiveUniversityOutcomeHandler,
        PaymentStatusHandler,
        LookupStudentTuitionHandler,
        AuthoritativePaymentQueries,
        PaymentGrpcController,
      ],
    };
  }
}
