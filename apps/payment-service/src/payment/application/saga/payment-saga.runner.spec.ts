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
      read: vi.fn(),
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
});
