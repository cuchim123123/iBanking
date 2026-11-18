import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { VerifyChallengeResult } from '@ibanking/contracts';
import { Payment } from '../../../domain';
import type {
  PaymentOperationsRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  VerificationClientPort,
} from '../../ports/payment.ports';
import type { PaymentSagaOrchestrator } from '../../saga/payment-saga.orchestrator';
import { VerifyOtpCommand } from './verify-otp.command';
import { VerifyOtpHandler } from './verify-otp.handler';

describe('VerifyOtpHandler', () => {
  const dummyClient = {} as unknown as PoolClient;

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyClient)),
  };

  const createDummyPayment = (
    status: 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' = 'PENDING_OTP',
  ) => {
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
      status,
      failureCode: null,
      version: 1,
    });
  };

  const mockPaymentRepo: PaymentRepositoryPort = {
    findById: vi.fn(async () => createDummyPayment('PENDING_OTP')),
    findByIdForUpdate: vi.fn(async () => null),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    countRecentIssuances: vi.fn(async () => 0),
  };

  const mockSagaRepo: PaymentSagaRepositoryPort = {
    findById: vi.fn(async () => null),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    claimNextRunnable: vi.fn(async () => null),
  };

  const mockOpsRepo: PaymentOperationsRepositoryPort = {
    findOperation: vi.fn(async () => null),
    saveOperation: vi.fn(async () => {}),
  };

  const mockOutbox: PaymentOutboxPort = {
    append: vi.fn(async () => {}),
  };

  const mockVerificationClient: VerificationClientPort = {
    createChallenge: vi.fn(),
    verifyChallenge: vi.fn(async () => ({
      result: VerifyChallengeResult.SUCCESS,
      remaining_attempts: 2,
    })),
  };

  const mockOrchestrator = {
    executeStep: vi.fn(async () => true),
  } as unknown as PaymentSagaOrchestrator;

  const makeHandler = () =>
    new VerifyOtpHandler(
      mockPaymentRepo,
      mockSagaRepo,
      mockOpsRepo,
      mockOutbox,
      mockUow,
      mockVerificationClient,
      mockOrchestrator,
      'test-otp-secret-key-32-chars-long!',
    );

  it('successfully authorizes payment and transitions to PROCESSING', async () => {
    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-1',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('status' in result && result.status).toBe('PROCESSING');
    expect(mockPaymentRepo.update).toHaveBeenCalled();
    expect(mockOpsRepo.saveOperation).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
    expect(mockOrchestrator.executeStep).toHaveBeenCalled();
  });

  it('rejects with OTP_INVALID on incorrect code', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: VerifyChallengeResult.INVALID_CODE,
      remaining_attempts: 1,
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-2',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '999999',
      }),
    );

    expect('error' in result && result.error).toBe('OTP_INVALID');
  });

  it('marks payment EXPIRED when verification reports EXPIRED', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: VerifyChallengeResult.EXPIRED,
      remaining_attempts: 0,
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-3',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('error' in result && result.error).toBe('OTP_EXPIRED');
    expect(mockPaymentRepo.update).toHaveBeenCalled();
  });

  it('returns OTP_ATTEMPTS_EXCEEDED when challenge is locked', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: VerifyChallengeResult.LOCKED,
      remaining_attempts: 0,
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-4',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('error' in result && result.error).toBe('OTP_ATTEMPTS_EXCEEDED');
  });
});
