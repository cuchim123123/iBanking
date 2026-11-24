import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Payment } from '../../../domain';
import type {
  OtpRateLimiterPort,
  PaymentOperationsRepositoryPort,
  PaymentRepositoryPort,
  PaymentUnitOfWorkPort,
  TransactionHandle,
  VerificationClientPort,
} from '../../ports/payment.ports';
import { ReissueOtpCommand } from './reissue-otp.command';
import { ReissueOtpHandler } from './reissue-otp.handler';

describe('ReissueOtpHandler', () => {
  const dummyTx: TransactionHandle = {};
  const payerId = 'payer-11111111-1111-1111-1111-111111111111';
  const paymentId = 'pay-11111111-1111-1111-1111-111111111111';

  const makePendingPayment = (status: 'PENDING_OTP' | 'PROCESSING' | 'FAILED' = 'PENDING_OTP') =>
    Payment.reconstitute({
      id: paymentId,
      payerId,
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
      otpExpiresAt: new Date(Date.now() + 120_000),
    });

  let mockPaymentRepo: PaymentRepositoryPort;
  let mockOpsRepo: PaymentOperationsRepositoryPort;
  let mockUow: PaymentUnitOfWorkPort;
  let mockVerificationClient: VerificationClientPort;
  let mockOtpRateLimiter: OtpRateLimiterPort;

  beforeEach(() => {
    const payment = makePendingPayment('PENDING_OTP');
    mockPaymentRepo = {
      findById: vi.fn(async () => payment),
      findByIdForUpdate: vi.fn(async () => payment),
      save: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      countRecentIssuances: vi.fn(async () => 0),
      recordOtpIssuance: vi.fn(async () => {}),
    };

    mockOpsRepo = {
      findOperation: vi.fn(async () => null),
      saveOperation: vi.fn(async () => {}),
      tryBeginOperation: vi.fn(async () => ({ kind: 'ACQUIRED' as const })),
      releaseInProgressOperation: vi.fn(async () => {}),
    };

    mockUow = {
      transaction: vi.fn(async (work) => work(dummyTx)),
    };

    mockVerificationClient = {
      createChallenge: vi.fn(),
      reissueChallenge: vi.fn(async () => ({
        challenge_id: 'chal-reissued-2',
        expires_at_iso: new Date(Date.now() + 300_000).toISOString(),
        ttl_seconds: 300,
        generation: 2,
      })),
      verifyChallenge: vi.fn(),
    };

    mockOtpRateLimiter = {
      consumeIssuanceQuota: vi.fn(async () => true),
    };
  });

  const makeHandler = (withRateLimiter = true) =>
    new ReissueOtpHandler(
      mockPaymentRepo,
      mockOpsRepo,
      mockUow,
      mockVerificationClient,
      3,
      300,
      300,
      withRateLimiter ? mockOtpRateLimiter : undefined,
    );

  it('reissues an OTP challenge for a PENDING_OTP payment and records issuance', async () => {
    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-key-1',
        paymentId,
      }),
    );

    expect('status' in result && result.status).toBe('PENDING_OTP');
    expect('paymentId' in result && result.paymentId).toBe(paymentId);
    expect(mockOtpRateLimiter.consumeIssuanceQuota).toHaveBeenCalledWith(payerId, 3, 300);
    expect(mockVerificationClient.reissueChallenge).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_id: paymentId,
        payer_id: payerId,
        ttl_seconds: 300,
      }),
    );
    expect(mockPaymentRepo.update).toHaveBeenCalled();
    expect(mockPaymentRepo.recordOtpIssuance).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId,
        payerId,
        generation: 2,
      }),
      dummyTx,
    );
    expect(mockOpsRepo.saveOperation).toHaveBeenCalled();
  });

  it('replays completed idempotency result without calling Redis or gRPC', async () => {
    const cached = {
      paymentId,
      status: 'PENDING_OTP' as const,
      amountVnd: '2000000',
      recipientEmail: 'student@example.com',
      expiresAt: '2026-11-24T12:00:00.000Z',
    };
    vi.mocked(mockOpsRepo.tryBeginOperation!).mockResolvedValueOnce({
      kind: 'COMPLETED',
      response: cached,
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-replay-1',
        paymentId,
      }),
    );

    expect(result).toEqual(cached);
    expect(mockVerificationClient.reissueChallenge).not.toHaveBeenCalled();
    expect(mockOtpRateLimiter.consumeIssuanceQuota).not.toHaveBeenCalled();
  });

  it('rejects reissuance on non-PENDING_OTP payment and releases operation lock', async () => {
    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(makePendingPayment('PROCESSING'));

    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-key-finalized',
        paymentId,
      }),
    );

    expect('error' in result && result.error).toBe('PAYMENT_ALREADY_FINALIZED');
    expect(mockOpsRepo.releaseInProgressOperation).toHaveBeenCalled();
    expect(mockVerificationClient.reissueChallenge).not.toHaveBeenCalled();
  });

  it('returns RATE_LIMITED when Redis OTP issuance quota is exhausted', async () => {
    vi.mocked(mockOtpRateLimiter.consumeIssuanceQuota).mockResolvedValueOnce(false);

    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-key-rl',
        paymentId,
      }),
    );

    expect('error' in result && result.error).toBe('RATE_LIMITED');
    expect(mockOpsRepo.releaseInProgressOperation).toHaveBeenCalled();
    expect(mockVerificationClient.reissueChallenge).not.toHaveBeenCalled();
  });

  it('fails closed with DEPENDENCY_UNAVAILABLE when Redis rate limiter throws', async () => {
    vi.mocked(mockOtpRateLimiter.consumeIssuanceQuota).mockRejectedValueOnce(
      new Error('Redis OOM or unavailable'),
    );

    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-key-redis-down',
        paymentId,
      }),
    );

    expect('error' in result && result.error).toBe('DEPENDENCY_UNAVAILABLE');
    expect(mockOpsRepo.releaseInProgressOperation).toHaveBeenCalled();
    expect(mockVerificationClient.reissueChallenge).not.toHaveBeenCalled();
  });

  it('maps gRPC FAILED_PRECONDITION (code 9) from reissueChallenge to PAYMENT_ALREADY_FINALIZED', async () => {
    vi.mocked(mockVerificationClient.reissueChallenge!).mockRejectedValueOnce(
      Object.assign(new Error('Verification evidence already exists'), { code: 9 }),
    );

    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-key-precond',
        paymentId,
      }),
    );

    expect('error' in result && result.error).toBe('PAYMENT_ALREADY_FINALIZED');
    expect(mockOpsRepo.releaseInProgressOperation).toHaveBeenCalled();
  });

  it('maps transient gRPC errors from reissueChallenge to DEPENDENCY_UNAVAILABLE', async () => {
    vi.mocked(mockVerificationClient.reissueChallenge!).mockRejectedValueOnce(
      new Error('gRPC UNAVAILABLE'),
    );

    const handler = makeHandler();
    const result = await handler.execute(
      new ReissueOtpCommand({
        payerId,
        key: 'reissue-key-grpc-err',
        paymentId,
      }),
    );

    expect('error' in result && result.error).toBe('DEPENDENCY_UNAVAILABLE');
    expect(mockOpsRepo.releaseInProgressOperation).toHaveBeenCalled();
  });
});
