import { PaymentOtpTransitionService } from '../../application/commands/shared/payment-otp-transition.service';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ProcessVerificationEventHandler } from '../../application/commands/process-verification-event/process-verification-event.handler';
import { VerificationEventConsumer } from './verification-event.consumer';
import { Payment, PaymentSaga } from '../../domain';
import type { VerificationEventEnvelope } from '@ibanking/contracts';
import type {
  ConsumerInboxPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';

describe('VerificationEventConsumer', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';
  const mockTx = { isTx: true };

  let mockUow: PaymentUnitOfWorkPort;
  let mockPaymentRepo: PaymentRepositoryPort;
  let mockSagaRepo: Required<Pick<PaymentSagaRepositoryPort, 'findByIdForUpdate' | 'update'>>;
  let mockOutbox: PaymentOutboxPort;
  let mockInbox: ConsumerInboxPort;
  let consumer: VerificationEventConsumer;

  const createPayment = (status: 'PENDING_OTP' | 'PROCESSING' = 'PENDING_OTP') =>
    Payment.reconstitute({
      createdAt: new Date(),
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
    mockSagaRepo = { findByIdForUpdate: vi.fn(), update: vi.fn() };
    mockOutbox = {
      append: vi.fn().mockResolvedValue(undefined),
    };
    mockInbox = {
      recordIfNew: vi.fn().mockResolvedValue(true),
    };

    consumer = new VerificationEventConsumer(
      new ProcessVerificationEventHandler(
        new PaymentOtpTransitionService(
          mockPaymentRepo,
          mockSagaRepo,
          mockOutbox,
          () => new Date(),
        ),
        mockUow,
        mockInbox,
        { notifyRunnable: vi.fn() },
      ),
    );
  });

  it('activates PENDING_OTP payment and saga on banking.verification.otp-verified.v1 (F-19 / B2)', async () => {
    const payment = createPayment('PENDING_OTP');
    const saga = PaymentSaga.create({
      now: new Date(),
      id: sampleUuid,
      payload: {},
      initialStep: 'REVALIDATE',
      initialStatus: 'AWAITING_OTP',
    });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findByIdForUpdate).mockResolvedValueOnce(saga);

    const event: VerificationEventEnvelope = {
      eventId: sampleUuid,
      schemaVersion: 1,
      eventType: 'banking.verification.otp-verified.v1',
      occurredAtUs: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        payerId: sampleUuid,
        verifyIdempotencyKey: 'key-1',
      },
    };

    await consumer.handleEvent(event);

    expect(payment.status).toBe('PROCESSING');
    expect(saga.status).toBe('RUNNING');
    expect(mockPaymentRepo.update).toHaveBeenCalledWith(payment, mockTx);
    expect(mockSagaRepo.update).toHaveBeenCalledWith(saga, mockTx);
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.otp-verified.v1' }),
      mockTx,
    );
  });

  it('is a strict no-op when payment is already PROCESSING (sync VerifyOtpHandler won race)', async () => {
    const payment = createPayment('PROCESSING');
    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);

    const event: VerificationEventEnvelope = {
      eventId: sampleUuid,
      schemaVersion: 1,
      eventType: 'banking.verification.otp-verified.v1',
      occurredAtUs: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        payerId: sampleUuid,
      },
    };

    await consumer.handleEvent(event);

    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
    expect(mockOutbox.append).not.toHaveBeenCalled();
  });

  it('acknowledges legacy expiration without changing the active replacement', async () => {
    const payment = createPayment('PENDING_OTP');
    payment.updateOtpWindow(new Date('2026-11-18T12:05:00Z'), 2);
    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    await expect(
      consumer.handleEvent({
        eventId: sampleUuid,
        schemaVersion: 1,
        eventType: 'banking.verification.otp-failed.v1',
        occurredAtUs: '2026-11-18T12:00:00.000000Z',
        payload: { paymentId: sampleUuid, payerId: sampleUuid, reason: 'OTP_EXPIRED' },
      }),
    ).resolves.toBe(true);
    expect(payment.otpGeneration).toBe(2);
    expect(payment.status).toBe('PENDING_OTP');
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
  });

  it('marks payment FAILED and fails saga on banking.verification.otp-failed.v1', async () => {
    const payment = createPayment('PENDING_OTP');
    const saga = PaymentSaga.create({
      now: new Date(),
      id: sampleUuid,
      payload: {},
      initialStep: 'REVALIDATE',
      initialStatus: 'AWAITING_OTP',
    });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(payment);
    vi.mocked(mockSagaRepo.findByIdForUpdate).mockResolvedValueOnce(saga);

    const event: VerificationEventEnvelope = {
      eventId: sampleUuid,
      schemaVersion: 1,
      eventType: 'banking.verification.otp-failed.v1',
      occurredAtUs: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        payerId: sampleUuid,
        reason: 'OTP_ATTEMPTS_EXCEEDED',
      },
    };

    await consumer.handleEvent(event);

    expect(payment.status).toBe('FAILED');
    expect(payment.failureCode).toBe('OTP_ATTEMPTS_EXCEEDED');
    expect(saga.status).toBe('FAILED');
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.failed.v1' }),
      mockTx,
    );
  });
});
