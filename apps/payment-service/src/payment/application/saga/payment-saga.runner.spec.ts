import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { PoolClient } from 'pg';
import { PaymentSagaRunner } from './payment-saga.runner';
import { PaymentSaga } from '../../domain';
import type { PaymentSagaRepositoryPort, PaymentUnitOfWorkPort } from '../ports/payment.ports';
import type { PaymentSagaOrchestrator } from './payment-saga.orchestrator';
import type { UniversityDispatchRunner } from './university-dispatch.runner';

describe('PaymentSagaRunner', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  let mockClient: PoolClient;
  let mockUow: PaymentUnitOfWorkPort;
  let mockSagaRepo: PaymentSagaRepositoryPort;
  let mockOrchestrator: PaymentSagaOrchestrator;
  let mockUniRunner: UniversityDispatchRunner;
  let runner: PaymentSagaRunner;

  beforeEach(() => {
    mockClient = {} as PoolClient;
    mockUow = {
      transaction: vi.fn(async (fn) =>
        fn(mockClient),
      ) as unknown as PaymentUnitOfWorkPort['transaction'],
    };
    mockSagaRepo = {
      findById: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
      claimNextRunnable: vi.fn(),
    };
    mockOrchestrator = {
      executeStepWithSaga: vi.fn(),
    } as unknown as PaymentSagaOrchestrator;
    mockUniRunner = {
      dispatchSaga: vi.fn(),
    } as unknown as UniversityDispatchRunner;

    runner = new PaymentSagaRunner(
      mockSagaRepo,
      mockUow,
      mockOrchestrator,
      mockUniRunner,
      50,
      1000,
    );
  });

  it('delegates AWAIT_UNIVERSITY step to UniversityDispatchRunner', async () => {
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'AWAIT_UNIVERSITY',
    });

    vi.mocked(mockSagaRepo.claimNextRunnable)
      .mockResolvedValueOnce(saga)
      .mockResolvedValueOnce(null);

    runner.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runner.stop();

    expect(mockUniRunner.dispatchSaga).toHaveBeenCalledWith(saga);
    expect(mockOrchestrator.executeStepWithSaga).not.toHaveBeenCalled();
  });

  it('delegates other steps to PaymentSagaOrchestrator', async () => {
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'REVALIDATE',
    });

    vi.mocked(mockSagaRepo.claimNextRunnable)
      .mockResolvedValueOnce(saga)
      .mockResolvedValueOnce(null);

    runner.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runner.stop();

    expect(mockOrchestrator.executeStepWithSaga).toHaveBeenCalledWith(saga);
    expect(mockUniRunner.dispatchSaga).not.toHaveBeenCalled();
  });

  it('isolates slow University HTTP steps in dedicated bulkhead without blocking general Saga steps', async () => {
    const uni1 = PaymentSaga.create({
      id: '01933df5-0000-7000-8000-000000000010',
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });
    const uni2 = PaymentSaga.create({
      id: '01933df5-0000-7000-8000-000000000011',
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });
    const gen1 = PaymentSaga.create({
      id: '01933df5-0000-7000-8000-000000000012',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    let releaseUniversity!: () => void;
    const universityBlocked = new Promise<void>((resolve) => {
      releaseUniversity = resolve;
    });

    const uniQueue = [uni1, uni2];
    const genQueue = [gen1];
    let maxConcurrentUni = 0;
    let activeUni = 0;
    const generalDone: string[] = [];

    const batchRepo: PaymentSagaRepositoryPort = {
      ...mockSagaRepo,
      claimNextRunnableBatch: vi.fn(async (_token, _lease, limit, filter) => {
        if (filter === 'university') {
          return uniQueue.splice(0, limit);
        }
        return genQueue.splice(0, limit);
      }),
    };

    const slowUniRunner = {
      dispatchSaga: vi.fn(async () => {
        activeUni++;
        maxConcurrentUni = Math.max(maxConcurrentUni, activeUni);
        await universityBlocked;
        activeUni--;
        return true;
      }),
    } as unknown as UniversityDispatchRunner;

    const fastOrchestrator = {
      executeStepWithSaga: vi.fn(async (s: PaymentSaga) => {
        generalDone.push(s.id);
        return true;
      }),
    } as unknown as PaymentSagaOrchestrator;

    const bulkheadRunner = new PaymentSagaRunner(
      batchRepo,
      mockUow,
      fastOrchestrator,
      slowUniRunner,
      {
        pollIntervalMs: 5000,
        leaseDurationMs: 5000,
        generalConcurrency: 4,
        universityConcurrency: 1,
      },
    );

    bulkheadRunner.start();
    // Wait briefly: general step MUST complete immediately even while university lane is saturated at cap=1
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(generalDone).toEqual([gen1.id]);
    expect(maxConcurrentUni).toBe(1);
    expect(bulkheadRunner.getConcurrencyStats().activeUniversity).toBe(1);

    // Release slow University call -> second queued University saga completes and graceful stop drains cleanly
    releaseUniversity();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await bulkheadRunner.stop();

    expect(slowUniRunner.dispatchSaga).toHaveBeenCalledTimes(2);
    expect(maxConcurrentUni).toBe(1);
  });

  it('coalesces wakeUp signals arriving mid-claim without sleeping for recovery pollIntervalMs', async () => {
    const saga = PaymentSaga.create({
      id: '01933df5-0000-7000-8000-000000000020',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    let resolveFirstClaim!: (value: PaymentSaga[]) => void;
    let callCount = 0;
    const completed: string[] = [];

    const batchRepo: PaymentSagaRepositoryPort = {
      ...mockSagaRepo,
      claimNextRunnableBatch: vi.fn(async (_t, _l, _limit, filter) => {
        if (filter === 'university') return [];
        callCount++;
        if (callCount === 1) {
          return new Promise<PaymentSaga[]>((resolve) => {
            resolveFirstClaim = resolve;
          });
        }
        if (callCount === 2) {
          return [saga];
        }
        return [];
      }),
    };

    const orchestrator = {
      executeStepWithSaga: vi.fn(async (s: PaymentSaga) => {
        completed.push(s.id);
        return true;
      }),
    } as unknown as PaymentSagaOrchestrator;

    const wakeRunner = new PaymentSagaRunner(batchRepo, mockUow, orchestrator, mockUniRunner, {
      pollIntervalMs: 10_000,
      leaseDurationMs: 5_000,
      generalConcurrency: 2,
      universityConcurrency: 1,
    });

    wakeRunner.start();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Fire wakeUp WHILE the first claim is still in-flight, then resolve the first claim as empty
    wakeRunner.wakeUp('general');
    resolveFirstClaim([]);

    // Must re-claim immediately (<150ms) rather than sleeping for 10_000ms recovery poll!
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(completed).toEqual([saga.id]);

    const tStop = Date.now();
    await wakeRunner.stop();
    // Graceful stop must NOT sleep for 10_000ms recovery poll!
    expect(Date.now() - tStop).toBeLessThan(1000);
  });
});
