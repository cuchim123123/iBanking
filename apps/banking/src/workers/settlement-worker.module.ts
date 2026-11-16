import { Module, type DynamicModule } from '@nestjs/common';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { Postgres } from '@ibanking/runtime/postgres';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { WorkRunner, type WorkItem } from '@ibanking/runtime/work-runner';
import { FinalizePaymentHandler } from '../payments/application/commands/finalize-payment/finalize-payment.handler';
import { RevalidatePaymentCommand } from '../payments/application/commands/revalidate-payment/revalidate-payment.command';
import { RevalidatePaymentHandler } from '../payments/application/commands/revalidate-payment/revalidate-payment.handler';
import { ResolvePaymentCommand } from '../payments/application/commands/resolve-payment/resolve-payment.command';
import { ResolvePaymentHandler } from '../payments/application/commands/resolve-payment/resolve-payment.handler';
import {
  UNIVERSITY_SETTLEMENT_PORT,
  type UniversitySettlementPort,
} from '../payments/application/ports/external/university-settlement.port';
import {
  FINALIZATION_UOW_PORT,
  PAYMENT_DISPATCH_PORT,
  PAYMENT_HOLD_PORT,
  type PaymentDispatchPort,
  type PaymentFinalizationUnitOfWork,
  type PaymentHoldPort,
} from '../payments/application/ports/transactions/payment-settlement.unit-of-work.port';
import { UniversitySettlementClient } from '../payments/infrastructure/clients/university-settlement.client';
import { SettlementSignalRunner } from '../payments/infrastructure/messaging/kafka/settlement-signal.runner';
import { PostgresPaymentSettlementUnitOfWork } from '../payments/infrastructure/persistence/transactions/postgres-payment-settlement.unit-of-work';
import { TUITION_READ_PORT } from '../tuition-lookup/application/ports/tuition-read.port';
import { UniversityTuitionClient } from '../tuition-lookup/infrastructure/clients/university-tuition.client';
import { WORKER_READINESS_CHECK, WorkerHealthController } from './worker-health.controller';

const SETTLEMENT_WORK_RUNNERS = {
  REVALIDATE: Symbol('SETTLEMENT_WORK_RUNNER_REVALIDATE'),
  RESOLVE: Symbol('SETTLEMENT_WORK_RUNNER_RESOLVE'),
} as const;

@Module({
  controllers: [WorkerHealthController],
  providers: [
    UniversityTuitionClient,
    { provide: TUITION_READ_PORT, useExisting: UniversityTuitionClient },
    PostgresPaymentSettlementUnitOfWork,
    UniversitySettlementClient,
    { provide: PAYMENT_HOLD_PORT, useExisting: PostgresPaymentSettlementUnitOfWork },
    { provide: PAYMENT_DISPATCH_PORT, useExisting: PostgresPaymentSettlementUnitOfWork },
    { provide: FINALIZATION_UOW_PORT, useExisting: PostgresPaymentSettlementUnitOfWork },
    { provide: UNIVERSITY_SETTLEMENT_PORT, useExisting: UniversitySettlementClient },
    {
      provide: FinalizePaymentHandler,
      useFactory: (
        unitOfWork: PaymentFinalizationUnitOfWork,
        config: BankingConfig,
      ): FinalizePaymentHandler => new FinalizePaymentHandler(unitOfWork, config.PARTNER_BANK_ID),
      inject: [FINALIZATION_UOW_PORT, SERVICE_CONFIG],
    },
    {
      provide: SETTLEMENT_WORK_RUNNERS.REVALIDATE,
      useFactory: (
        db: Postgres,
        config: BankingConfig,
        holds: PaymentHoldPort,
        university: UniversitySettlementPort,
      ) => {
        if (config.BANKING_WORKERS_MODE !== 'external') {
          return { trigger() {} };
        }
        const handler = new RevalidatePaymentHandler(holds, university);
        const pollMs =
          config.SETTLEMENT_TRANSPORT_MODE === 'kafka' ? config.WORK_SWEEP_MS : config.WORK_POLL_MS;
        return new WorkRunner(
          db,
          config,
          'outbox',
          ['REVALIDATE'],
          ({ payment_id }: WorkItem) => handler.execute(new RevalidatePaymentCommand(payment_id)),
          pollMs,
        );
      },
      inject: [Postgres, SERVICE_CONFIG, PAYMENT_HOLD_PORT, UNIVERSITY_SETTLEMENT_PORT],
    },
    {
      provide: SETTLEMENT_WORK_RUNNERS.RESOLVE,
      useFactory: (
        db: Postgres,
        config: BankingConfig,
        dispatches: PaymentDispatchPort,
        university: UniversitySettlementPort,
        finalize: FinalizePaymentHandler,
      ) => {
        if (config.BANKING_WORKERS_MODE !== 'external') {
          return { trigger() {} };
        }
        const handler = new ResolvePaymentHandler(dispatches, university, finalize);
        const pollMs =
          config.SETTLEMENT_TRANSPORT_MODE === 'kafka' ? config.WORK_SWEEP_MS : config.WORK_POLL_MS;
        return new WorkRunner(
          db,
          config,
          'outbox',
          ['RESOLVE'],
          ({ payment_id }: WorkItem) => handler.execute(new ResolvePaymentCommand(payment_id)),
          pollMs,
        );
      },
      inject: [
        Postgres,
        SERVICE_CONFIG,
        PAYMENT_DISPATCH_PORT,
        UNIVERSITY_SETTLEMENT_PORT,
        FinalizePaymentHandler,
      ],
    },
    {
      provide: SettlementSignalRunner,
      useFactory: (
        config: BankingConfig,
        revalidateRunner: Pick<WorkRunner, 'trigger'>,
        resolveRunner: Pick<WorkRunner, 'trigger'>,
      ) =>
        new SettlementSignalRunner(
          config,
          {
            triggerRevalidate: () => revalidateRunner.trigger(),
            triggerResolve: () => resolveRunner.trigger(),
          },
          {
            active:
              config.BANKING_WORKERS_MODE === 'external' &&
              config.SETTLEMENT_TRANSPORT_MODE === 'kafka',
          },
        ),
      inject: [SERVICE_CONFIG, SETTLEMENT_WORK_RUNNERS.REVALIDATE, SETTLEMENT_WORK_RUNNERS.RESOLVE],
    },
    {
      provide: WORKER_READINESS_CHECK,
      useFactory: (runner: SettlementSignalRunner) => () => runner.isReady(),
      inject: [SettlementSignalRunner],
    },
  ],
})
export class SettlementWorkerModule {
  static register(config: BankingConfig): DynamicModule {
    return {
      module: SettlementWorkerModule,
      imports: [RuntimeModule.register(config)],
    };
  }
}
