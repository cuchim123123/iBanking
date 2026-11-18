import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { PoolClient } from 'pg';
import { PaymentSagaReplyConsumer } from './payment-saga-reply.consumer';
import { Payment, PaymentSaga } from '../../domain';
import type { SagaReplyEnvelope } from '@ibanking/contracts';
import type {
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';
import type { SagaCommandDispatcher } from '../../application/saga/saga-command.dispatcher';

describe('PaymentSagaReplyConsumer', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  let mockClient: PoolClient;
  let mockUow: PaymentUnitOfWorkPort;
  let mockPaymentRepo: PaymentRepositoryPort;
  let mockSagaRepo: PaymentSagaRepositoryPort;
  let mockGuardRepo: ObligationGuardRepositoryPort;
  let mockOutbox: PaymentOutboxPort;
  let mockDispatcher: SagaCommandDispatcher;
  let consumer: PaymentSagaReplyConsumer;

  const createPayment = (
    status: 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' = 'PROCESSING',
  ) => {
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
      status,
      failureCode: null,
      version: 1,
    });
  };

  beforeEach(() => {
    mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [{ event_id: sampleUuid }] }),
    } as unknown as PoolClient;

    mockUow = {
      transaction: vi.fn(async (fn) =>
        fn(mockClient),
      ) as unknown as PaymentUnitOfWorkPort['transaction'],
      read: vi.fn(),
    };
    mockPaymentRepo = {
      findById: vi.fn(),
      findByIdForUpdate: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
    };
    mockSagaRepo = {
      findById: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
      claimNextRunnable: vi.fn(),
    };
    mockGuardRepo = {
      claim: vi.fn(),
      release: vi.fn(),
      findByObligationId: vi.fn(),
    };
    mockOutbox = {
      append: vi.fn().mockResolvedValue(undefined),
    };
    mockDispatcher = {
      dispatchReserveFunds: vi.fn(),
      dispatchCaptureFunds: vi.fn(),
      dispatchReleaseFunds: vi.fn(),
      dispatchPostJournal: vi.fn(),
    } as unknown as SagaCommandDispatcher;

    consumer = new PaymentSagaReplyConsumer(
      mockPaymentRepo,
      mockSagaRepo,
      mockGuardRepo,
      mockOutbox,
      mockUow,
      mockDispatcher,
      'test-bank',
      900,
    );
  });

  it('handles reserve SUCCESS reply: places hold and transitions saga to DISPATCH_UNIVERSITY', async () => {
    const payment = createPayment('PROCESSING');
    const saga = PaymentSaga.create({ id: sampleUuid, payload: {}, initialStep: 'REVALIDATE' });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findById).mockResolvedValueOnce(saga);

    const reply: SagaReplyEnvelope = {
      replyId: sampleUuid,
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: 'SUCCESS',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { reservationId: sampleUuid },
    };

    const handled = await consumer.handleReply(reply);

    expect(handled).toBe(true);
    expect(saga.currentStep).toBe('DISPATCH_UNIVERSITY');
    expect(payment.status).toBe('AWAITING_UNIVERSITY');
    expect(mockPaymentRepo.update).toHaveBeenCalledWith(payment, mockClient);
    expect(mockSagaRepo.update).toHaveBeenCalledWith(saga, mockClient);
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.hold-placed.v1' }),
      mockClient,
    );
  });

  it('handles reserve FAILED reply: fails payment, releases obligation guard, and fails saga', async () => {
    const payment = createPayment('PROCESSING');
    const saga = PaymentSaga.create({ id: sampleUuid, payload: {}, initialStep: 'REVALIDATE' });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findById).mockResolvedValueOnce(saga);

    const reply: SagaReplyEnvelope = {
      replyId: sampleUuid,
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: 'FAILED',
      code: 'INSUFFICIENT_FUNDS',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { result: 'INSUFFICIENT_FUNDS' },
    };

    const handled = await consumer.handleReply(reply);

    expect(handled).toBe(true);
    expect(saga.status).toBe('FAILED');
    expect(payment.status).toBe('FAILED');
    expect(mockGuardRepo.release).toHaveBeenCalledWith(payment.id, mockClient);
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.failed.v1' }),
      mockClient,
    );
  });

  it('handles capture SUCCESS reply: transitions to POST_LEDGER and dispatches PostJournal command', async () => {
    const payment = createPayment('AWAITING_UNIVERSITY');
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'CAPTURE_ACCOUNT',
    });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findById).mockResolvedValueOnce(saga);

    const reply: SagaReplyEnvelope = {
      replyId: sampleUuid,
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'CAPTURE',
      replyType: 'account.reply.capture-funds.v1',
      status: 'SUCCESS',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { capturedAmountVnd: '2000000' },
    };

    const handled = await consumer.handleReply(reply);

    expect(handled).toBe(true);
    expect(saga.currentStep).toBe('POST_LEDGER');
    expect(mockDispatcher.dispatchPostJournal).toHaveBeenCalledWith(payment, saga, mockClient);
  });

  it('handles ledger SUCCESS reply: finalizes payment to SUCCEEDED and completes saga', async () => {
    const payment = createPayment('AWAITING_UNIVERSITY');
    const saga = PaymentSaga.create({ id: sampleUuid, payload: {}, initialStep: 'POST_LEDGER' });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findById).mockResolvedValueOnce(saga);

    const reply: SagaReplyEnvelope = {
      replyId: sampleUuid,
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'POST_LEDGER',
      replyType: 'ledger.reply.post-journal.v1',
      status: 'SUCCESS',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { journalId: 'jour-1' },
    };

    const handled = await consumer.handleReply(reply);

    expect(handled).toBe(true);
    expect(payment.status).toBe('SUCCEEDED');
    expect(saga.status).toBe('COMPLETED');
    expect(mockGuardRepo.release).toHaveBeenCalledWith(payment.id, mockClient);
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.captured.v1' }),
      mockClient,
    );
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.email.receipt-requested.v1' }),
      mockClient,
    );
  });

  it('handles release SUCCESS reply: marks payment FAILED and releases guard', async () => {
    const payment = createPayment('AWAITING_UNIVERSITY');
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: { reason: 'UNIVERSITY_DECLINED' },
      initialStep: 'COMPENSATE_RELEASE',
    });
    saga.markCompensating('UNIVERSITY_DECLINED');

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findById).mockResolvedValueOnce(saga);

    const reply: SagaReplyEnvelope = {
      replyId: sampleUuid,
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RELEASE',
      replyType: 'account.reply.release-funds.v1',
      status: 'SUCCESS',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { result: 'SUCCESS' },
    };

    const handled = await consumer.handleReply(reply);

    expect(handled).toBe(true);
    expect(payment.status).toBe('FAILED');
    expect(saga.status).toBe('FAILED');
    expect(mockGuardRepo.release).toHaveBeenCalledWith(payment.id, mockClient);
  });
});
