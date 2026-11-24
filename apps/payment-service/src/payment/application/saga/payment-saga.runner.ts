import { randomUUID } from 'node:crypto';
import type { PaymentSaga } from '../../domain';
import {
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type SagaClaimFilter,
  type SagaLane,
  type SagaWakeUpListenerPort,
} from '../ports/payment.ports';
import { PaymentSagaOrchestrator } from './payment-saga.orchestrator';
import { UniversityDispatchRunner } from './university-dispatch.runner';

interface LaneRuntime {
  readonly lane: SagaLane;
  readonly filter: SagaClaimFilter;
  readonly maxConcurrency: number;
  readonly active: Set<Promise<void>>;
  wakeRequested: boolean;
  wakeSignal: (() => void) | null;
  loopPromise: Promise<void> | null;
}

export interface PaymentSagaRunnerOptions {
  pollIntervalMs?: number;
  leaseDurationMs?: number;
  generalConcurrency?: number;
  universityConcurrency?: number;
  wakeUpListener?: SagaWakeUpListenerPort;
}

/**
 * Dual-pool bounded-concurrency Payment Saga worker:
 * - General lane processes local DB / Kafka-command Saga steps (`SAGA_WORKER_CONCURRENCY`).
 * - University Bulkhead lane isolates external University HTTP calls (`SAGA_UNIVERSITY_CONCURRENCY`)
 *   so slow or degraded University APIs cannot head-of-line block unrelated Saga progression.
 * - Coalesced `wakeRequested` flags + PostgreSQL LISTEN/NOTIFY guarantee zero lost wake-ups
 *   while retaining `pollIntervalMs` strictly for scheduled retries and crash lease recovery.
 */
export class PaymentSagaRunner {
  private readonly logger = {
    log: (msg: string) => console.info(`[PaymentSagaRunner] ${msg}`),
    warn: (msg: string) => console.warn(`[PaymentSagaRunner] ${msg}`),
    error: (msg: string, stack?: string) =>
      console.error(`[PaymentSagaRunner] ${msg}${stack ? `\n${stack}` : ''}`),
  };

  private running = false;
  private readonly workerId = randomUUID();
  private readonly pollIntervalMs: number;
  private readonly leaseDurationMs: number;
  private readonly generalLane: LaneRuntime;
  private readonly universityLane: LaneRuntime | null;
  private readonly wakeUpListener?: SagaWakeUpListenerPort;

  constructor(
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    _uow: PaymentUnitOfWorkPort,
    private readonly orchestrator: PaymentSagaOrchestrator,
    private readonly universityDispatchRunner?: UniversityDispatchRunner,
    pollIntervalOrOptions: number | PaymentSagaRunnerOptions = 2000,
    leaseDurationMs: number = 30000,
  ) {
    void _uow;
    const opts: PaymentSagaRunnerOptions =
      typeof pollIntervalOrOptions === 'number'
        ? { pollIntervalMs: pollIntervalOrOptions, leaseDurationMs }
        : pollIntervalOrOptions;

    this.pollIntervalMs = Math.max(50, Math.floor(opts.pollIntervalMs ?? 2000));
    this.leaseDurationMs = Math.max(1000, Math.floor(opts.leaseDurationMs ?? leaseDurationMs));
    this.wakeUpListener = opts.wakeUpListener;

    const generalConcurrency = Math.max(1, Math.floor(opts.generalConcurrency ?? 8));
    const universityConcurrency = Math.max(1, Math.floor(opts.universityConcurrency ?? 4));
    const enableBulkhead = Boolean(
      this.universityDispatchRunner && this.sagaRepository.claimNextRunnableBatch,
    );

    this.generalLane = {
      lane: 'general',
      filter: enableBulkhead ? 'general' : 'all',
      maxConcurrency: generalConcurrency,
      active: new Set(),
      wakeRequested: false,
      wakeSignal: null,
      loopPromise: null,
    };

    this.universityLane = enableBulkhead
      ? {
          lane: 'university',
          filter: 'university',
          maxConcurrency: universityConcurrency,
          active: new Set(),
          wakeRequested: false,
          wakeSignal: null,
          loopPromise: null,
        }
      : null;
  }

  onModuleInit(): void {
    this.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  getConcurrencyStats(): {
    activeGeneral: number;
    activeUniversity: number;
    maxGeneralConcurrency: number;
    maxUniversityConcurrency: number;
  } {
    return {
      activeGeneral: this.generalLane.active.size,
      activeUniversity: this.universityLane?.active.size ?? 0,
      maxGeneralConcurrency: this.generalLane.maxConcurrency,
      maxUniversityConcurrency: this.universityLane?.maxConcurrency ?? 0,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.log(
      `Starting PaymentSagaRunner [worker: ${this.workerId}, general=${this.generalLane.maxConcurrency}, university=${this.universityLane?.maxConcurrency ?? 0}, recoveryPoll=${this.pollIntervalMs}ms]`,
    );

    if (this.wakeUpListener) {
      void this.wakeUpListener
        .start((lane) => {
          this.wakeUp(lane);
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Wake-up listener startup warning (recovery poll active): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }

    this.generalLane.loopPromise = this.runLaneLoop(this.generalLane);
    if (this.universityLane) {
      this.universityLane.loopPromise = this.runLaneLoop(this.universityLane);
    }
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.logger.log(`Stopping PaymentSagaRunner [worker: ${this.workerId}]`);
    this.wakeUp('all');

    if (this.wakeUpListener) {
      await this.wakeUpListener.stop().catch(() => undefined);
    }

    const loops = [this.generalLane.loopPromise, this.universityLane?.loopPromise].filter(
      (p): p is Promise<void> => p !== null && p !== undefined,
    );
    await Promise.allSettled(loops);
    this.generalLane.loopPromise = null;
    if (this.universityLane) {
      this.universityLane.loopPromise = null;
    }

    // Wait for all bounded in-flight Saga executions to finish gracefully before pool shutdown
    const inFlight = [
      ...this.generalLane.active,
      ...(this.universityLane ? this.universityLane.active : []),
    ];
    if (inFlight.length > 0) {
      await Promise.allSettled(inFlight);
    }
  }

  wakeUp(target: SagaLane | 'all' = 'all'): void {
    if (target === 'all' || target === 'general') {
      this.signalLane(this.generalLane);
    }
    if ((target === 'all' || target === 'university') && this.universityLane) {
      this.signalLane(this.universityLane);
    }
  }

  private signalLane(lane: LaneRuntime): void {
    lane.wakeRequested = true;
    if (lane.wakeSignal) {
      const fn = lane.wakeSignal;
      lane.wakeSignal = null;
      fn();
    }
  }

  private async runLaneLoop(lane: LaneRuntime): Promise<void> {
    while (this.running) {
      try {
        const availableSlots = lane.maxConcurrency - lane.active.size;
        if (availableSlots <= 0) {
          // Backpressure: wait until at least one in-flight worker completes or runner stops
          await this.waitForSlotOrStop(lane);
          continue;
        }

        // Reset coalesced wake flag right before claiming; any wake arriving during claim re-sets it
        lane.wakeRequested = false;
        // payment_sagas.leased_by is a PostgreSQL uuid column; mint a unique UUID per claim batch
        // so concurrent lane workers never collide on lease ownership or fail uuid casting.
        const claimToken = randomUUID();

        const claimed = await this.claimBatch(claimToken, availableSlots, lane.filter);

        if (claimed.length > 0) {
          for (const saga of claimed) {
            this.dispatchInLane(lane, saga);
          }
          // If batch filled our available slots or more work may remain, loop immediately
          if (claimed.length >= availableSlots || lane.wakeRequested) {
            continue;
          }
        }

        if (!this.running) break;
        if (lane.wakeRequested) continue;

        await this.sleepWithWake(lane, this.pollIntervalMs);
      } catch (err) {
        this.logger.error(
          `Error in PaymentSagaRunner [${lane.lane}] loop: ${(err as Error).message}`,
        );
        if (!this.running) break;
        await this.sleepWithWake(lane, Math.min(1000, this.pollIntervalMs));
      }
    }
  }

  private async claimBatch(
    claimToken: string,
    availableSlots: number,
    filter: SagaClaimFilter,
  ): Promise<PaymentSaga[]> {
    if (this.sagaRepository.claimNextRunnableBatch) {
      return this.sagaRepository.claimNextRunnableBatch(
        claimToken,
        this.leaseDurationMs,
        availableSlots,
        filter,
      );
    }
    const single = await this.sagaRepository.claimNextRunnable(claimToken, this.leaseDurationMs);
    return single ? [single] : [];
  }

  private dispatchInLane(lane: LaneRuntime, saga: PaymentSaga): void {
    const task = (async () => {
      try {
        if (
          this.universityDispatchRunner &&
          (saga.currentStep === 'DISPATCH_UNIVERSITY' || saga.currentStep === 'AWAIT_UNIVERSITY')
        ) {
          await this.universityDispatchRunner.dispatchSaga(saga);
        } else {
          await this.orchestrator.executeStepWithSaga(saga);
        }
      } catch (err) {
        this.logger.error(
          `Unhandled error executing saga ${saga.id} in lane ${lane.lane}: ${(err as Error).message}`,
          (err as Error).stack,
        );
      }
    })().finally(() => {
      lane.active.delete(task);
      if (this.running) {
        // Wake the lane immediately so backpressured work can claim the freed slot
        const fn = lane.wakeSignal;
        if (fn) {
          lane.wakeSignal = null;
          fn();
        }
      }
    });

    lane.active.add(task);
  }

  private waitForSlotOrStop(lane: LaneRuntime): Promise<void> {
    if (!this.running || lane.active.size < lane.maxConcurrency) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (lane.wakeSignal === done) {
          lane.wakeSignal = null;
        }
        resolve();
      };
      lane.wakeSignal = done;
      if (!this.running || lane.active.size < lane.maxConcurrency) {
        done();
      }
    });
  }

  private sleepWithWake(lane: LaneRuntime, durationMs: number): Promise<void> {
    if (!this.running || lane.wakeRequested) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (lane.wakeSignal === finish) {
          lane.wakeSignal = null;
        }
        resolve();
      };
      const timer = setTimeout(finish, durationMs);
      timer.unref();
      lane.wakeSignal = finish;
      if (!this.running || lane.wakeRequested) {
        finish();
      }
    });
  }
}
