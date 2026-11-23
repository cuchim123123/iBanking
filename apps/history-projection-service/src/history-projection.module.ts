import { Module } from '@nestjs/common';
import { SERVICE_CONFIG, loadConfig, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import {
  HEALTH_READINESS_CHECK,
  ServiceHealthController,
} from '@ibanking/runtime/health.controller';
import { MongoReadService } from './projection/infrastructure/persistence/mongo-read.service';
import { MongoPaymentProjectionRepository } from './projection/infrastructure/persistence/mongo-payment-projection.repository';
import {
  PAYMENT_PROJECTION_STORE_PORT,
  type PaymentProjectionStorePort,
} from './projection/application/ports/payment-projection-store.port';
import { MongoPaymentHistoryDao } from './projection/infrastructure/persistence/dao/mongo-payment-history.dao';
import { MongoPaymentStatusDao } from './projection/infrastructure/persistence/dao/mongo-payment-status.dao';
import { MongoPaymentTimelineDao } from './projection/infrastructure/persistence/dao/mongo-payment-timeline.dao';
import { MongoReadProjectionWatermarkDao } from './projection/infrastructure/persistence/dao/mongo-read-projection-watermark.dao';
import { PAYMENT_CLIENT_PORT } from './projection/application/ports/authoritative-read-client.port';
import { GrpcPaymentClientAdapter } from './projection/infrastructure/clients/grpc-payment-client.adapter';
import { AuthoritativeFallbackPaymentDao } from './projection/infrastructure/clients/authoritative-fallback-payment.dao';
import {
  READ_PROJECTION_WATERMARK_PORT,
  READ_MODEL_OBSERVABILITY_PORT,
  type ReadModelObservabilityPort,
  type ReadProjectionWatermarkPort,
} from './projection/application/ports/read-model-watermark.port';
import {
  CqrsPaymentHistoryRouter,
  CqrsPaymentStatusRouter,
  CqrsPaymentTimelineRouter,
  DefaultReadModelObservability,
} from './projection/application/queries/cqrs-read-routers';
import {
  PAYMENT_HISTORY_READ_PORT,
  type PaymentHistoryReadPort,
} from './projection/application/ports/payment-history.dao.port';
import {
  PAYMENT_STATUS_READ_PORT,
  type PaymentStatusReadPort,
} from './projection/application/ports/payment-status.dao.port';
import {
  PAYMENT_TIMELINE_READ_PORT,
  type PaymentTimelineReadPort,
} from './projection/application/ports/payment-timeline.dao.port';
import { PaymentHistoryHandler } from './projection/application/queries/payment-history.handler';
import { PaymentStatusHandler } from './projection/application/queries/payment-status.handler';
import { PaymentTimelineHandler } from './projection/application/queries/payment-timeline.handler';
import { ProjectDomainEventHandler } from './projection/application/commands/project-domain-event/project-domain-event.handler';
import { ProjectorRunner } from './projection/infrastructure/messaging/projector.runner';
import {
  SSE_CATCHUP_READ_PORT,
  SSE_PUBLISHER_PORT,
  type SseCatchupReadPort,
  type SseStreamPublisherPort,
} from './events/application/ports/sse-stream.port';
import { MongoSseCatchupDao } from './events/infrastructure/persistence/mongo-sse-catchup.dao';
import { SseBrokerService } from './events/infrastructure/sse-broker.service';
import { SseNotificationCoordinator } from './events/application/services/sse-notification.coordinator';
import { SseKafkaConsumerRunner } from './events/infrastructure/messaging/sse-kafka-consumer.runner';
import { PaymentHistoryController } from './presentation/http/payment-history.controller';
import { PaymentTimelineController } from './presentation/http/payment-timeline.controller';
import { SseController } from './events/presentation/http/sse.controller';
import { JwtAuthGuard } from './presentation/http/guards/jwt-auth.guard';

@Module({
  controllers: [
    PaymentHistoryController,
    PaymentTimelineController,
    SseController,
    ServiceHealthController,
  ],
  providers: [
    {
      provide: SERVICE_CONFIG,
      useFactory: () => loadConfig('history-projection'),
    },
    JwtAuthGuard,
    MongoReadService,
    {
      provide: HEALTH_READINESS_CHECK,
      useFactory: (mongo: MongoReadService, projector: ProjectorRunner) => async () => {
        if (mongo.isConfigured()) {
          await mongo.ping();
        }
        if (!projector.isReady()) {
          throw new Error('Projector worker is not ready');
        }
      },
      inject: [MongoReadService, ProjectorRunner],
    },
    MongoPaymentProjectionRepository,
    {
      provide: PAYMENT_PROJECTION_STORE_PORT,
      useExisting: MongoPaymentProjectionRepository,
    },
    MongoPaymentHistoryDao,
    MongoPaymentStatusDao,
    MongoPaymentTimelineDao,
    MongoReadProjectionWatermarkDao,
    {
      provide: READ_PROJECTION_WATERMARK_PORT,
      useExisting: MongoReadProjectionWatermarkDao,
    },
    {
      provide: PAYMENT_CLIENT_PORT,
      useFactory: (config: HistoryProjectionConfig) =>
        new GrpcPaymentClientAdapter(config.PAYMENT_SERVICE_GRPC, {
          serviceId: 'history-projection-service',
          token: config.INTERNAL_GRPC_TOKEN,
        }),
      inject: [SERVICE_CONFIG],
    },
    AuthoritativeFallbackPaymentDao,
    {
      provide: READ_MODEL_OBSERVABILITY_PORT,
      useClass: DefaultReadModelObservability,
    },
    {
      provide: PAYMENT_HISTORY_READ_PORT,
      useFactory: (
        mongoDao: MongoPaymentHistoryDao,
        watermarks: ReadProjectionWatermarkPort,
        observability: ReadModelObservabilityPort,
      ) =>
        new CqrsPaymentHistoryRouter(mongoDao, {
          mode: 'read_with_watermark_fallback',
          readWatermarks: watermarks,
          observability,
        }),
      inject: [
        MongoPaymentHistoryDao,
        READ_PROJECTION_WATERMARK_PORT,
        READ_MODEL_OBSERVABILITY_PORT,
      ],
    },
    {
      provide: PAYMENT_STATUS_READ_PORT,
      useFactory: (
        mongoDao: MongoPaymentStatusDao,
        fallbackDao: AuthoritativeFallbackPaymentDao,
        watermarks: ReadProjectionWatermarkPort,
        observability: ReadModelObservabilityPort,
      ) =>
        new CqrsPaymentStatusRouter(mongoDao, fallbackDao, {
          mode: 'read_with_watermark_fallback',
          readWatermarks: watermarks,
          observability,
        }),
      inject: [
        MongoPaymentStatusDao,
        AuthoritativeFallbackPaymentDao,
        READ_PROJECTION_WATERMARK_PORT,
        READ_MODEL_OBSERVABILITY_PORT,
      ],
    },
    {
      provide: PAYMENT_TIMELINE_READ_PORT,
      useFactory: (
        mongoDao: MongoPaymentTimelineDao,
        fallbackDao: AuthoritativeFallbackPaymentDao,
        watermarks: ReadProjectionWatermarkPort,
        observability: ReadModelObservabilityPort,
      ) =>
        new CqrsPaymentTimelineRouter(mongoDao, fallbackDao, {
          mode: 'read_with_watermark_fallback',
          readWatermarks: watermarks,
          observability,
        }),
      inject: [
        MongoPaymentTimelineDao,
        AuthoritativeFallbackPaymentDao,
        READ_PROJECTION_WATERMARK_PORT,
        READ_MODEL_OBSERVABILITY_PORT,
      ],
    },
    {
      provide: PaymentHistoryHandler,
      useFactory: (payments: PaymentHistoryReadPort) => new PaymentHistoryHandler(payments),
      inject: [PAYMENT_HISTORY_READ_PORT],
    },
    {
      provide: PaymentStatusHandler,
      useFactory: (statuses: PaymentStatusReadPort) => new PaymentStatusHandler(statuses),
      inject: [PAYMENT_STATUS_READ_PORT],
    },
    {
      provide: PaymentTimelineHandler,
      useFactory: (timelines: PaymentTimelineReadPort) => new PaymentTimelineHandler(timelines),
      inject: [PAYMENT_TIMELINE_READ_PORT],
    },
    {
      provide: ProjectDomainEventHandler,
      useFactory: (store: PaymentProjectionStorePort) => new ProjectDomainEventHandler(store),
      inject: [PAYMENT_PROJECTION_STORE_PORT],
    },
    {
      provide: ProjectorRunner,
      useFactory: (config: HistoryProjectionConfig, handler: ProjectDomainEventHandler) =>
        new ProjectorRunner(config, handler),
      inject: [SERVICE_CONFIG, ProjectDomainEventHandler],
    },
    SseBrokerService,
    {
      provide: SSE_PUBLISHER_PORT,
      useExisting: SseBrokerService,
    },
    MongoSseCatchupDao,
    {
      provide: SSE_CATCHUP_READ_PORT,
      useExisting: MongoSseCatchupDao,
    },
    {
      provide: SseNotificationCoordinator,
      useFactory: (
        publisher: SseStreamPublisherPort,
        catchup: SseCatchupReadPort,
        config: HistoryProjectionConfig,
      ) =>
        new SseNotificationCoordinator(publisher, catchup, {
          enabled: config.SSE_ENABLED,
          catchupLimit: config.SSE_CATCHUP_LIMIT,
        }),
      inject: [SSE_PUBLISHER_PORT, SSE_CATCHUP_READ_PORT, SERVICE_CONFIG],
    },
    {
      provide: SseKafkaConsumerRunner,
      useFactory: (config: HistoryProjectionConfig, coordinator: SseNotificationCoordinator) =>
        new SseKafkaConsumerRunner(config, coordinator),
      inject: [SERVICE_CONFIG, SseNotificationCoordinator],
    },
  ],
  exports: [
    PAYMENT_HISTORY_READ_PORT,
    PAYMENT_STATUS_READ_PORT,
    PAYMENT_TIMELINE_READ_PORT,
    ProjectorRunner,
  ],
})
export class HistoryProjectionModule {}
