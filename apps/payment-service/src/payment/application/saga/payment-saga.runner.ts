import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
} from '../ports/payment.ports';
import { PaymentSagaOrchestrator } from './payment-saga.orchestrator';
import { UniversityDispatchRunner } from './university-dispatch.runner';

@Injectable()
export class PaymentSagaRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentSagaRunner.name);
  private running = false;
  private readonly claimToken = randomUUID();
  private loopPromise: Promise<void> | null = null;
  private wakeUpSignal: (() => void) | null = null;

  constructor(
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly orchestrator: PaymentSagaOrchestrator,
    private readonly universityDispatchRunner?: UniversityDispatchRunner,
    private readonly pollIntervalMs: number = 500,
    private readonly leaseDurationMs: number = 30000,
  ) {}

  onModuleInit(): void {
    this.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.log(`Starting PaymentSagaRunner [worker: ${this.claimToken}]`);
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.logger.log(`Stopping PaymentSagaRunner [worker: ${this.claimToken}]`);
    this.wakeUp();
    if (this.loopPromise) {
      await this.loopPromise;
    }
  }

  wakeUp(): void {
    if (this.wakeUpSignal) {
      const signal = this.wakeUpSignal;
      this.wakeUpSignal = null;
      signal();
    }
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        const claimed = await this.uow.transaction(async (client) => {
          return this.sagaRepository.claimNextRunnable(
            this.claimToken,
            this.leaseDurationMs,
            client,
          );
        });

        if (claimed) {
          if (
            this.universityDispatchRunner &&
            (claimed.currentStep === 'DISPATCH_UNIVERSITY' ||
              claimed.currentStep === 'AWAIT_UNIVERSITY')
          ) {
            await this.universityDispatchRunner.dispatchSaga(claimed);
            continue;
          }
          await this.orchestrator.executeStepWithSaga(claimed);
          continue;
        }

        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            this.wakeUpSignal = null;
            resolve();
          }, this.pollIntervalMs);
          this.wakeUpSignal = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wakeUpSignal = null;
      } catch (err) {
        this.logger.error(`Error in PaymentSagaRunner loop: ${(err as Error).message}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }
}
