import { VERIFY_OPERATION_PORT } from './application/ports/verify-operation.port';
import { PostgresVerifyOperationRepository } from './infrastructure/persistence/postgres-verify-operation.repository';
import {
  OTP_FINGERPRINT_PORT,
  OTP_VERIFICATION_PORT,
} from './application/ports/otp-verification.port';
import { HmacOtpFingerprint } from './infrastructure/otp-fingerprint.adapter';
import { PaymentOtpTransitionService } from './application/commands/shared/payment-otp-transition.service';
import { RecoverUniversityOutcomeHandler } from './application/commands/recover-university-outcome/recover-university-outcome.handler';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { PARTICIPANT_EVIDENCE_PORT } from './application/ports/participant-evidence.port';
import { SAGA_REPLY_UNIT_OF_WORK } from './application/ports/saga-reply.unit-of-work.port';
import { PostgresSagaReplyUnitOfWork } from './infrastructure/persistence/postgres-saga-reply.unit-of-work';
import { GrpcParticipantEvidenceAdapter } from './infrastructure/clients/grpc-participant-evidence.adapter';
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
import { ApplyUniversityOutcomeHandler } from './application/commands/apply-university-outcome/apply-university-outcome.handler';
import {
  PAYMENT_INQUIRY_PORT,
  type PaymentInquiryPort,
} from './application/ports/payment-inquiry.port';
import {
  PAYMENT_HISTORY_PORT,
  type PaymentHistoryPort,
} from './application/ports/payment-history.port';
import { InspectPaymentHandler } from './application/queries/inspect-payment/inspect-payment.handler';
import { InspectPaymentTimelineHandler } from './application/queries/inspect-payment-timeline/inspect-payment-timeline.handler';
import { GetPayerWatermarkHandler } from './application/queries/get-payer-watermark/get-payer-watermark.handler';
import { ListPaymentHistoryHandler } from './application/queries/list-payment-history/list-payment-history.handler';
import { PostgresPaymentInquiryDao } from './infrastructure/persistence/postgres-payment-inquiry.dao';
import { PostgresPaymentHistoryDao } from './infrastructure/persistence/postgres-payment-history.dao';
import { PaymentReadGrpcController } from './presentation/grpc/payment-read-grpc.controller';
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
import { PostgresSagaWakeUpAdapter } from './infrastructure/messaging/postgres-saga-wakeup.adapter';
import { SagaCommandDispatcher } from './application/saga/saga-command.dispatcher';
import { UniversityDispatchRunner } from './application/saga/university-dispatch.runner';
import { PaymentSagaReplyConsumer } from './infrastructure/messaging/payment-saga-reply.consumer';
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
          useFactory: () => new PostgresUniversityInboxRepository(),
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
          useExisting: UNIVERSITY_CLIENT_PORT,
        },
        {
          provide: SagaCommandDispatcher,
          useFactory: (outbox: PaymentOutboxPort) => new SagaCommandDispatcher(outbox),
          inject: [PAYMENT_OUTBOX_PORT],
        },
        {
          provide: UniversityDispatchRunner,
          useFactory: (payments, sagas, uow, gateway, applyOutcome) =>
            new UniversityDispatchRunner(
              payments,
              sagas,
              uow,
              gateway,
              applyOutcome,
              options.config.SAGA_MAX_ATTEMPTS,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            UNIVERSITY_GATEWAY_PORT,
            ApplyUniversityOutcomeHandler,
          ],
        },
        {
          provide: PARTICIPANT_EVIDENCE_PORT,
          useFactory: (account, ledger) => new GrpcParticipantEvidenceAdapter(account, ledger),
          inject: [ACCOUNT_CLIENT_PORT, LEDGER_CLIENT_PORT],
        },
        {
          provide: SAGA_REPLY_UNIT_OF_WORK,
          useFactory: (uow, payments, sagas, guards, outbox) =>
            new PostgresSagaReplyUnitOfWork(uow, payments, sagas, guards, outbox),
          inject: [
            PAYMENT_UNIT_OF_WORK_PORT,
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            OBLIGATION_GUARD_REPOSITORY_PORT,
            PAYMENT_OUTBOX_PORT,
          ],
        },
        {
          provide: ProcessSagaReplyHandler,
          useFactory: (uow, evidence, wake: SagaWakeUpPort) =>
            new ProcessSagaReplyHandler(
              uow,
              evidence,
              options.config.PARTNER_BANK_ID,
              options.config.TUITION_WINDOW_SECONDS,
              (paymentId, body) =>
                submissionFingerprint(options.config.PARTNER_BANK_ID, paymentId, body),
              wake,
            ),
          inject: [SAGA_REPLY_UNIT_OF_WORK, PARTICIPANT_EVIDENCE_PORT, SAGA_WAKEUP_PORT],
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
            evidence,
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
              evidence,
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
            PARTICIPANT_EVIDENCE_PORT,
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
          provide: OTP_FINGERPRINT_PORT,
          useFactory: () => new HmacOtpFingerprint(options.config.OTP_HMAC_KEY),
        },
        { provide: OTP_VERIFICATION_PORT, useExisting: VERIFICATION_CLIENT_PORT },
        {
          provide: PaymentOtpTransitionService,
          useFactory: (payments, sagas, outbox) =>
            new PaymentOtpTransitionService(payments, sagas, outbox, () => new Date()),
          inject: [PAYMENT_REPOSITORY_PORT, PAYMENT_SAGA_REPOSITORY_PORT, PAYMENT_OUTBOX_PORT],
        },
        {
          provide: VERIFY_OPERATION_PORT,
          useFactory: () =>
            new PostgresVerifyOperationRepository(
              options.pool,
              options.config.PAYMENT_VERIFY_LEASE_MS,
            ),
        },
        {
          provide: VerifyOtpHandler,
          useFactory: (payments, operations, uow, verification, fingerprints, transitions, wake) =>
            new VerifyOtpHandler(
              payments,
              operations,
              uow,
              verification,
              fingerprints,
              transitions,
              wake,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            VERIFY_OPERATION_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            OTP_VERIFICATION_PORT,
            OTP_FINGERPRINT_PORT,
            PaymentOtpTransitionService,
            SAGA_WAKEUP_PORT,
          ],
        },
        {
          provide: ApplyUniversityOutcomeHandler,
          useFactory: (payments, sagas, uow, inbox, dispatcher, outbox) =>
            new ApplyUniversityOutcomeHandler(
              payments,
              sagas,
              uow,
              inbox,
              dispatcher,
              outbox,
              options.config.PARTNER_BANK_ID,
            ),
          inject: [
            PAYMENT_REPOSITORY_PORT,
            PAYMENT_SAGA_REPOSITORY_PORT,
            PAYMENT_UNIT_OF_WORK_PORT,
            UNIVERSITY_INBOX_PORT,
            SagaCommandDispatcher,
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
          provide: PAYMENT_INQUIRY_PORT,
          useFactory: () => new PostgresPaymentInquiryDao(options.pool),
        },
        {
          provide: PAYMENT_HISTORY_PORT,
          useFactory: () => new PostgresPaymentHistoryDao(options.pool),
        },
        {
          provide: InspectPaymentHandler,
          useFactory: (read: PaymentInquiryPort) => new InspectPaymentHandler(read),
          inject: [PAYMENT_INQUIRY_PORT],
        },
        {
          provide: InspectPaymentTimelineHandler,
          useFactory: (read: PaymentInquiryPort) => new InspectPaymentTimelineHandler(read),
          inject: [PAYMENT_INQUIRY_PORT],
        },
        {
          provide: GetPayerWatermarkHandler,
          useFactory: (read: PaymentHistoryPort) => new GetPayerWatermarkHandler(read),
          inject: [PAYMENT_HISTORY_PORT],
        },
        {
          provide: ListPaymentHistoryHandler,
          useFactory: (read: PaymentHistoryPort) => new ListPaymentHistoryHandler(read),
          inject: [PAYMENT_HISTORY_PORT],
        },
        {
          provide: ProcessVerificationEventHandler,
          useFactory: (transitions, uow, inbox, wake) =>
            new ProcessVerificationEventHandler(transitions, uow, inbox, wake),
          inject: [
            PaymentOtpTransitionService,
            PAYMENT_UNIT_OF_WORK_PORT,
            CONSUMER_INBOX_PORT,
            SAGA_WAKEUP_PORT,
          ],
        },
        {
          provide: VerificationEventConsumer,
          useFactory: (handler: ProcessVerificationEventHandler) =>
            new VerificationEventConsumer(handler),
          inject: [ProcessVerificationEventHandler],
        },
        {
          provide: RecoverUniversityOutcomeHandler,
          useFactory: (gateway, apply) => new RecoverUniversityOutcomeHandler(gateway, apply),
          inject: [UNIVERSITY_GATEWAY_PORT, ApplyUniversityOutcomeHandler],
        },
        PaymentGrpcController,
        PaymentReadGrpcController,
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
        ApplyUniversityOutcomeHandler,
        PaymentStatusHandler,
        LookupStudentTuitionHandler,
        PaymentGrpcController,
      ],
    };
  }
}
