import { describe, expect, it, vi } from 'vitest';
import { Payment, PaymentSaga } from '../../../domain';
import type {
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  TransactionHandle,
  UniversityInboxPort,
} from '../../ports/payment.ports';
import type { PaymentSagaOrchestrator } from '../../saga/payment-saga.orchestrator';
import type { SagaCommandDispatcher } from '../../saga/saga-command.dispatcher';
import { ReceiveUniversityOutcomeCommand } from './receive-university-outcome.command';
import { ReceiveUniversityOutcomeHandler } from './receive-university-outcome.handler';

describe('ReceiveUniversityOutcomeHandler', () => {
  const dummyTx: TransactionHandle = {};

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyTx)),
  };

  const createDummyPayment = () => {
    return Payment.reconstitute({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payerId: 'payer-11111111-1111-1111-1111-111111111111',
      accountId: 'acc-11111111-1111-1111-1111-111111111111',
      obligationId: 'ob-11111111-1111-1111-1111-111111111111',
      obligationVersion: '1',
      studentId: 'SV001',
      amountVnd: '2000000',
      termsVersion: '2026.1',
      recipientEmail: 'student@example.com',
      status: 'AWAITING_UNIVERSITY',
      failureCode: null,
      version: 2,
      requestFingerprint: 'a'.repeat(64),
    });
  };

  const createDummySaga = () => {
    return PaymentSaga.create({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payload: {},
      initialStep: 'AWAIT_UNIVERSITY',
    });
  };

  const mockPaymentRepo: PaymentRepositoryPort = {
    findById: vi.fn(async () => createDummyPayment()),
    findByIdForUpdate: vi.fn(async () => createDummyPayment()),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    countRecentIssuances: vi.fn(async () => 0),
  };

  const mockSagaRepo: PaymentSagaRepositoryPort = {
    findById: vi.fn(async () => createDummySaga()),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    claimNextRunnable: vi.fn(async () => null),
  };

  const mockUniversityInbox: UniversityInboxPort = {
    recordIfNew: vi.fn(async () => true),
  };

  const mockOrchestrator = {
    executeStep: vi.fn(async () => true),
  } as unknown as PaymentSagaOrchestrator;

  const makeHandler = () =>
    new ReceiveUniversityOutcomeHandler(
      mockPaymentRepo,
      mockSagaRepo,
      mockUow,
      mockUniversityInbox,
      mockOrchestrator,
      'test-bank',
    );

  it('advances saga to CAPTURE_ACCOUNT on ACCEPTED outcome', async () => {
    const handler = makeHandler();

    const success = await handler.execute(
      new ReceiveUniversityOutcomeCommand({
        eventId: '00000000-0000-0000-0000-000000000001',
        result: {
          outcome: 'ACCEPTED',
          bankId: 'test-bank',
          paymentId: 'pay-11111111-1111-1111-1111-111111111111',
          settlementId: '00000000-0000-0000-0000-000000000002',
          recordedAt: new Date().toISOString(),
          requestFingerprint: 'a'.repeat(64),
        },
      }),
    );

    expect(success).toBe(true);
    expect(mockUniversityInbox.recordIfNew).toHaveBeenCalled();
    expect(mockSagaRepo.update).toHaveBeenCalled();
    expect(mockOrchestrator.executeStep).toHaveBeenCalled();
  });

  it('advances saga to COMPENSATING on REJECTED outcome', async () => {
    const handler = makeHandler();

    const success = await handler.execute(
      new ReceiveUniversityOutcomeCommand({
        eventId: '00000000-0000-0000-0000-000000000002',
        result: {
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
          bankId: 'test-bank',
          paymentId: 'pay-11111111-1111-1111-1111-111111111111',
          recordedAt: new Date().toISOString(),
          requestFingerprint: 'a'.repeat(64),
        },
      }),
    );

    expect(success).toBe(true);
    expect(mockSagaRepo.update).toHaveBeenCalled();
    expect(mockOrchestrator.executeStep).toHaveBeenCalled();
  });

  it('rejects callback on bankId mismatch', async () => {
    const handler = makeHandler();
    const success = await handler.execute(
      new ReceiveUniversityOutcomeCommand({
        eventId: '00000000-0000-0000-0000-000000000003',
        result: {
          outcome: 'ACCEPTED',
          bankId: 'wrong-bank',
          paymentId: 'pay-11111111-1111-1111-1111-111111111111',
          settlementId: '00000000-0000-0000-0000-000000000002',
          recordedAt: new Date().toISOString(),
          requestFingerprint: 'a'.repeat(64),
        },
      }),
    );

    expect(success).toBe(false);
  });

  it('dispatches capture funds command via Kafka and updates payment to PROCESSING when commandDispatcher is present', async () => {
    const dummyPayment = createDummyPayment();
    const dummySaga = createDummySaga();
    const localPaymentRepo: PaymentRepositoryPort = {
      ...mockPaymentRepo,
      findById: vi.fn(async () => dummyPayment),
      findByIdForUpdate: vi.fn(async () => dummyPayment),
    };
    const localSagaRepo: PaymentSagaRepositoryPort = {
      ...mockSagaRepo,
      findById: vi.fn(async () => dummySaga),
      findByIdForUpdate: vi.fn(async () => dummySaga),
    };
    const mockDispatcher = {
      dispatchCaptureFunds: vi.fn(async () => 'cmd-1'),
      dispatchReleaseFunds: vi.fn(async () => 'cmd-2'),
    } as unknown as SagaCommandDispatcher;

    const handler = new ReceiveUniversityOutcomeHandler(
      localPaymentRepo,
      localSagaRepo,
      mockUow,
      mockUniversityInbox,
      mockOrchestrator,
      'test-bank',
      mockDispatcher,
    );

    const success = await handler.execute(
      new ReceiveUniversityOutcomeCommand({
        eventId: '00000000-0000-0000-0000-000000000004',
        result: {
          outcome: 'ACCEPTED',
          bankId: 'test-bank',
          paymentId: 'pay-11111111-1111-1111-1111-111111111111',
          settlementId: '00000000-0000-0000-0000-000000000002',
          recordedAt: new Date().toISOString(),
          requestFingerprint: 'a'.repeat(64),
        },
      }),
    );

    expect(success).toBe(true);
    expect(dummyPayment.status).toBe('PROCESSING');
    expect(dummySaga.currentStep).toBe('AWAITING_CAPTURE_REPLY');
    expect(mockDispatcher.dispatchCaptureFunds).toHaveBeenCalled();
    expect(mockOrchestrator.executeStep).not.toHaveBeenCalled();
  });
});
