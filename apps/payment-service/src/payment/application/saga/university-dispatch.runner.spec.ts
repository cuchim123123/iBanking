import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { PoolClient } from 'pg';
import { UniversityDispatchRunner } from './university-dispatch.runner';
import { Payment, PaymentSaga } from '../../domain';
import type { UniversityGatewayPort } from '../ports/university-gateway.port';
import type {
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../ports/payment.ports';
import type { SagaCommandDispatcher } from './saga-command.dispatcher';

describe('UniversityDispatchRunner', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  let mockClient: PoolClient;
  let mockUow: PaymentUnitOfWorkPort;
  let mockPaymentRepo: PaymentRepositoryPort;
  let mockSagaRepo: PaymentSagaRepositoryPort;
  let mockGateway: UniversityGatewayPort;
  let mockDispatcher: SagaCommandDispatcher;
  let runner: UniversityDispatchRunner;

  const createPayment = () => {
    return Payment.reconstitute({
      id: sampleUuid,
      payerId: sampleUuid,
      accountId: sampleUuid,
      obligationId: sampleUuid,
      obligationVersion: '1',
      studentId: 'SV001',
      amountVnd: '2000000',
      termsVersion: '2026.1',
      recipientEmail: 'student@example.com',
      status: 'AWAITING_UNIVERSITY',
      failureCode: null,
      version: 1,
      acceptUntil: new Date(Date.now() + 900000),
    });
  };

  beforeEach(() => {
    mockClient = {} as PoolClient;
    mockUow = {
      transaction: vi.fn(async (fn) =>
        fn(mockClient),
      ) as unknown as PaymentUnitOfWorkPort['transaction'],
    };
    mockPaymentRepo = {
      findById: vi.fn(),
      findByIdForUpdate: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
      countRecentIssuances: vi.fn().mockResolvedValue(0),
    };
    mockSagaRepo = {
      findById: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
      claimNextRunnable: vi.fn(),
    };
    mockGateway = {
      lookupObligation: vi.fn(),
      submitTuitionSettlement: vi.fn(),
      inquireTuitionSettlement: vi.fn(),
      closeTuitionSettlement: vi.fn(),
    };
    mockDispatcher = {
      dispatchReserveFunds: vi.fn(),
      dispatchCaptureFunds: vi.fn(),
      dispatchReleaseFunds: vi.fn(),
      dispatchPostJournal: vi.fn(),
    } as unknown as SagaCommandDispatcher;

    runner = new UniversityDispatchRunner(
      mockPaymentRepo,
      mockSagaRepo,
      mockUow,
      mockGateway,
      mockDispatcher,
      900,
    );
  });

  it('dispatches submission, receives CONFIRMED, and dispatches CaptureFundsCommand', async () => {
    const payment = createPayment();
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });

    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(payment);
    vi.mocked(mockGateway.submitTuitionSettlement).mockResolvedValueOnce({
      outcome: 'CONFIRMED',
      settlementId: 'settle-1',
    });

    const success = await runner.dispatchSaga(saga);

    expect(success).toBe(true);
    expect(saga.currentStep).toBe('AWAITING_CAPTURE_REPLY');
    expect(payment.status).toBe('PROCESSING');
    expect(mockPaymentRepo.update).toHaveBeenCalled();
    expect(mockDispatcher.dispatchCaptureFunds).toHaveBeenCalledWith(payment, saga, mockClient);
    expect(mockSagaRepo.update).toHaveBeenCalledWith(saga, mockClient);
  });

  it('dispatches submission, receives DEFINITIVELY_DECLINED, and dispatches ReleaseFundsCommand', async () => {
    const payment = createPayment();
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });

    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(payment);
    vi.mocked(mockGateway.submitTuitionSettlement).mockResolvedValueOnce({
      outcome: 'DEFINITIVELY_DECLINED',
      code: 'TUITION_ALREADY_PAID',
    });

    const success = await runner.dispatchSaga(saga);

    expect(success).toBe(true);
    expect(saga.status).toBe('COMPENSATING');
    expect(mockDispatcher.dispatchReleaseFunds).toHaveBeenCalledWith(
      payment,
      saga,
      'TUITION_ALREADY_PAID',
      mockClient,
    );
  });

  it('dispatches submission, receives PENDING_ASYNC, transitions to AWAIT_UNIVERSITY', async () => {
    const payment = createPayment();
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });

    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(payment);
    vi.mocked(mockGateway.submitTuitionSettlement).mockResolvedValueOnce({
      outcome: 'PENDING_ASYNC',
    });

    const success = await runner.dispatchSaga(saga);

    expect(success).toBe(true);
    expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');
    expect(mockDispatcher.dispatchCaptureFunds).not.toHaveBeenCalled();
    expect(mockDispatcher.dispatchReleaseFunds).not.toHaveBeenCalled();
  });
});
