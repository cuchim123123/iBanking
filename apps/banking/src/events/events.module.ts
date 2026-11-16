import { Module } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { CustomersModule } from '../customers/customers.module';
import {
  SSE_CATCHUP_READ_PORT,
  SSE_PUBLISHER_PORT,
  type SseCatchupReadPort,
  type SseStreamPublisherPort,
} from './application/ports/sse-stream.port';
import { SseNotificationCoordinator } from './application/services/sse-notification.coordinator';
import { SseKafkaConsumerRunner } from './infrastructure/messaging/sse-kafka-consumer.runner';
import { PostgresSseCatchupDao } from './infrastructure/persistence/postgres-sse-catchup.dao';
import { SseBrokerService } from './infrastructure/sse-broker.service';
import { SseController } from './presentation/http/sse.controller';

@Module({
  imports: [CustomersModule],
  controllers: [SseController],
  providers: [
    SseBrokerService,
    { provide: SSE_PUBLISHER_PORT, useExisting: SseBrokerService },
    {
      provide: PostgresSseCatchupDao,
      useFactory: (db: Postgres) => new PostgresSseCatchupDao(db),
      inject: [Postgres],
    },
    { provide: SSE_CATCHUP_READ_PORT, useExisting: PostgresSseCatchupDao },
    {
      provide: SseNotificationCoordinator,
      useFactory: (
        publisher: SseStreamPublisherPort,
        catchup: SseCatchupReadPort,
        config: BankingConfig,
      ) =>
        new SseNotificationCoordinator(publisher, catchup, {
          enabled: config.SSE_ENABLED,
          catchupLimit: config.SSE_CATCHUP_LIMIT,
        }),
      inject: [SSE_PUBLISHER_PORT, SSE_CATCHUP_READ_PORT, SERVICE_CONFIG],
    },
    {
      provide: SseKafkaConsumerRunner,
      useFactory: (config: BankingConfig, coordinator: SseNotificationCoordinator) =>
        new SseKafkaConsumerRunner(config, coordinator),
      inject: [SERVICE_CONFIG, SseNotificationCoordinator],
    },
  ],
})
export class EventsModule {}
