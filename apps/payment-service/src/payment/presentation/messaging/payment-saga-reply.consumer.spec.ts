import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ProcessSagaReplyHandler } from '../../application/commands/process-saga-reply/process-saga-reply.handler';
import { PaymentSagaReplyConsumer } from './payment-saga-reply.consumer';
import { Payment, PaymentSaga } from '../../domain';
import type { SagaReplyEnvelope } from '@ibanking/contracts';
import type {
  ConsumerInboxPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';
import type { SagaCommandDispatcher } from '../../application/saga/saga-command.dispatcher';

describe('PaymentSagaReplyConsumer', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  const mockTx = { isTx: true };
  let mockUow: PaymentUnitOfWorkPort;
  let mockPaymentRepo: PaymentRepositoryPort;
  let mockSagaRepo: PaymentSagaRepositoryPort;
  let mockGuardRepo: ObligationGuardRepositoryPort;
  let mockOutbox: PaymentOutboxPort;
  let mockInbox: ConsumerInboxPort;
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
    mockUow = {
      transaction: vi.fn(async (fn) => fn(mockTx)),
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
    mockGuardRepo = {
      claim: vi.fn(),
      release: vi.fn(),
      findByObligationId: vi.fn(),
    };
    mockOutbox = {
      append: vi.fn().mockResolvedValue(undefined),
    };
    mockInbox = {
      recordIfNew: vi.fn().mockResolvedValue(true),
    };
    mockDispatcher = {
      dispatchReserveFunds: vi.fn(),
      dispatchCaptureFunds: vi.fn(),
      dispatchReleaseFunds: vi.fn(),
      dispatchPostJournal: vi.fn(),
    } as unknown as SagaCommandDispatcher;

    consumer = new PaymentSagaReplyConsumer(
      new ProcessSagaReplyHandler(
        mockPaymentRepo,
        mockSagaRepo,
        mockGuardRepo,
        mockOutbox,
        mockUow,
        mockInbox,
        mockDispatcher,
        'test-bank',
        900,
      ),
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
    expect(mockPaymentRepo.update).toHaveBeenCalledWith(payment, mockTx);
    expect(mockSagaRepo.update).toHaveBeenCalledWith(saga, mockTx);
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.hold-placed.v1' }),
      mockTx,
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
    expect(mockGuardRepo.release).toHaveBeenCalledWith(payment.id, mockTx);
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.failed.v1' }),
      mockTx,
    );
  });

  it('handles capture success after University acceptance and dispatches PostJournal', async () => {
    const payment = createPayment();
    const cutoff = new Date(Date.now() + 60_000);
    payment.placeHold(
      cutoff,
      {
        obligationId: payment.obligationId,
        expectedVersion: '1',
        amountVnd: '2000000',
        currency: 'VND',
        acceptUntil: cutoff.toISOString(),
      },
      'a'.repeat(64),
    );
    expect(
      payment.recordUniversityEvidence(
        {
          outcome: 'ACCEPTED',
          bankId: 'test-bank',
          paymentId: payment.id,
          requestFingerprint: 'a'.repeat(64),
          recordedAt: new Date().toISOString(),
          settlementId: sampleUuid,
        },
        'test-bank',
        true,
      ),
    ).toBe('APPLIED');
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
    expect(payment.status).toBe('PROCESSING');
    expect(saga.currentStep).toBe('AWAITING_LEDGER_REPLY');
    expect(mockDispatcher.dispatchPostJournal).toHaveBeenCalledWith(payment, saga, mockTx);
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
    expect(mockGuardRepo.release).not.toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.captured.v1' }),
      mockTx,
    );
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.email.receipt-requested.v1' }),
      mockTx,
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
    expect(mockGuardRepo.release).toHaveBeenCalledWith(payment.id, mockTx);
  });

  it('handles release FAILED reply: does NOT mark payment FAILED or release guard, schedules retry', async () => {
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
      status: 'FAILED',
      code: 'RELEASE_FAILED_TEMPORARY',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { error: 'Temporary connection error' },
    };

    const handled = await consumer.handleReply(reply);

    expect(handled).toBe(true);
    expect(payment.status).toBe('AWAITING_UNIVERSITY'); // Not marked FAILED
    expect(saga.status).toBe('COMPENSATING'); // Not marked FAILED
    expect(mockGuardRepo.release).not.toHaveBeenCalled(); // Obligation guard remains active
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
    expect(mockSagaRepo.update).toHaveBeenCalledWith(saga, mockTx); // Scheduled retry persisted
  });

  it('drops unexpected reserve reply when saga step does not match replyType', async () => {
    const payment = createPayment('AWAITING_UNIVERSITY');
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'POST_LEDGER',
    });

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
    expect(saga.currentStep).toBe('POST_LEDGER'); // Unchanged
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
  });

  it('drops stale reply when commandId does not match saga.lastCommandId', async () => {
    const payment = createPayment('PROCESSING');
    const saga = PaymentSaga.create({
      id: sampleUuid,
      payload: {},
      initialStep: 'REVALIDATE',
    });
    const currentCommandId = '01933df5-0000-7000-8000-000000000099';
    saga.recordDispatchedCommand(currentCommandId);

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findById).mockResolvedValueOnce(saga);

    // Reply arrives for an old, stale command
    const staleCommandId = '01933df5-0000-7000-8000-000000000011';
    const reply: SagaReplyEnvelope = {
      replyId: sampleUuid,
      commandId: staleCommandId,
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
    expect(saga.currentStep).toBe('REVALIDATE'); // Unchanged
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
  });
});
