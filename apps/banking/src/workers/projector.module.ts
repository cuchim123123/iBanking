import { Module, type DynamicModule } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { MongoReadService } from '../database/mongo-read.service';
import { ProjectDomainEventHandler } from '../payments/application/commands/project-domain-event/project-domain-event.handler';
import {
  PAYMENT_PROJECTION_STORE_PORT,
  type PaymentProjectionStorePort,
} from '../payments/application/ports/external/payment-projection-store.port';
import { ProjectorRunner } from '../payments/infrastructure/messaging/kafka/projector.runner';
import { MongoPaymentProjectionRepository } from '../payments/infrastructure/persistence/repositories/mongo-payment-projection.repository';
import {
  WORKER_DB_PING,
  WORKER_READINESS_CHECK,
  WorkerHealthController,
} from './worker-health.controller';

@Module({
  controllers: [WorkerHealthController],
  providers: [
    MongoReadService,
    MongoPaymentProjectionRepository,
    { provide: PAYMENT_PROJECTION_STORE_PORT, useExisting: MongoPaymentProjectionRepository },
    {
      provide: ProjectDomainEventHandler,
      useFactory: (store: PaymentProjectionStorePort) => new ProjectDomainEventHandler(store),
      inject: [PAYMENT_PROJECTION_STORE_PORT],
    },
    {
      provide: ProjectorRunner,
      useFactory: (config: BankingConfig, handler: ProjectDomainEventHandler) =>
        new ProjectorRunner(config, handler),
      inject: [SERVICE_CONFIG, ProjectDomainEventHandler],
    },
    {
      provide: WORKER_DB_PING,
      useFactory: (mongoRead: MongoReadService) => () => mongoRead.ping(),
      inject: [MongoReadService],
    },
    {
      provide: WORKER_READINESS_CHECK,
      useFactory: (runner: ProjectorRunner) => () => runner.isReady(),
      inject: [ProjectorRunner],
    },
  ],
})
export class ProjectorModule {
  static register(config: BankingConfig): DynamicModule {
    return {
      module: ProjectorModule,
      imports: [RuntimeModule.register(config, { includeDatabase: false })],
    };
  }
}
