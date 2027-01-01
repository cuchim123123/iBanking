import type { VerifyOperationPort } from '../../ports/verify-operation.port';
import { PaymentOtpTransitionService } from '../shared/payment-otp-transition.service';
import type { OtpVerificationPort } from '../../ports/otp-verification.port';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Payment, PaymentSaga } from '../../../domain';
import type {
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../../ports/payment.ports';
import { VerifyOtpCommand } from './verify-otp.command';
import { VerifyOtpHandler } from './verify-otp.handler';

describe('VerifyOtpHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  const dummyClient = {};

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyClient)),
  };

  const createDummyPayment = (
    status: 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' = 'PENDING_OTP',
    otpExpiresAt: Date | null = new Date(Date.now() + 180_000),
  ) => {
    return Payment.reconstitute({
      createdAt: new Date(),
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
      otpExpiresAt,
    });
  };

  const mockPaymentRepo: PaymentRepositoryPort = {
    findById: vi.fn(async () => createDummyPayment('PENDING_OTP')),
    findByIdForUpdate: vi.fn(async () => createDummyPayment()),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    countRecentIssuances: vi.fn(async () => 0),
  };

  const mockSagaRepo = {
    findByIdForUpdate: vi.fn(async (id: string) =>
      PaymentSaga.create({
        now: new Date(),
        id,
        payload: {},
        initialStep: 'REVALIDATE',
        initialStatus: 'AWAITING_OTP',
      }),
    ),
    update: vi.fn(),
  };

  const mockOpsRepo: VerifyOperationPort = {
    admit: vi.fn(async (_identity, _generation, allowNew) =>
      allowNew
        ? { kind: 'ACQUIRED' as const, token: 'claim', generation: null }
        : { kind: 'ABSENT' as const },
    ),
    relinquish: vi.fn(),
    complete: vi.fn(),
  };

  const mockOutbox: PaymentOutboxPort = {
    append: vi.fn(async () => {}),
  };

  const mockVerificationClient: OtpVerificationPort = {
    verifyChallenge: vi.fn(async () => ({ result: 'VERIFIED' as const })),
  };
  const wake = { notifyRunnable: vi.fn() };
  const makeHandler = () =>
    new VerifyOtpHandler(
      mockPaymentRepo,
      mockOpsRepo,
      mockUow,
      mockVerificationClient,
      { fingerprint: () => Buffer.from('test') },
      new PaymentOtpTransitionService(mockPaymentRepo, mockSagaRepo, mockOutbox, () => new Date()),
      wake,
    );

  it('fails closed when the locked row disappeared during verification', async () => {
    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(null);

    await expect(
      makeHandler().execute(
        new VerifyOtpCommand({
          payerId: createDummyPayment().payerId,
          paymentId: createDummyPayment().id,
          key: 'missing',
          otp: '123456',
        }),
      ),
    ).resolves.toEqual({ error: 'PAYMENT_NOT_FOUND' });
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
    expect(mockOpsRepo.complete).toHaveBeenCalledWith(
      expect.anything(),
      'claim',
      { error: 'PAYMENT_NOT_FOUND' },
      dummyClient,
    );
    expect(wake.notifyRunnable).not.toHaveBeenCalled();
  });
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
    expect(mockOpsRepo.complete).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
    expect(wake.notifyRunnable).toHaveBeenCalled();
  });

  it('rejects new Idempotency-Key on already PROCESSING/SUCCEEDED payment with PAYMENT_ALREADY_FINALIZED (F-20 / B3)', async () => {
    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(createDummyPayment('PROCESSING'));

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'brand-new-key',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '000000',
      }),
    );

    expect('error' in result && result.error).toBe('PAYMENT_ALREADY_FINALIZED');
  });

  it('maps gRPC error on verifyChallenge to DEPENDENCY_UNAVAILABLE (F-21 / B4)', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockRejectedValueOnce(
      new Error('gRPC UNAVAILABLE'),
    );

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-grpc-err',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('error' in result && result.error).toBe('DEPENDENCY_UNAVAILABLE');
    expect(mockOpsRepo.relinquish).toHaveBeenCalledWith(expect.anything(), 'claim');
  });

  it('rejects with OTP_INVALID on incorrect code and caches failed operation', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'INVALID_CODE',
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
    expect(mockOpsRepo.complete).toHaveBeenCalled();
  });

  it('marks payment EXPIRED when verification reports EXPIRED', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'EXPIRED',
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

  it('marks payment FAILED and returns OTP_ATTEMPTS_EXCEEDED when challenge is locked', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'LOCKED',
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
    expect(mockPaymentRepo.update).toHaveBeenCalled();
  });

  it('fails closed with OTP_REISSUE_REQUIRED keeping PENDING_OTP when Redis challenge is missing within open OTP window', async () => {
    vi.mocked(mockPaymentRepo.update).mockClear();
    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(
      createDummyPayment('PENDING_OTP', new Date(Date.now() + 120_000)),
    );
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'NOT_FOUND',
      reissueRequired: false,
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-not-found-open',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('error' in result && result.error).toBe('OTP_REISSUE_REQUIRED');
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
  });

  it('honors a fresh-code instruction from Verification when the cached Banking deadline is older', async () => {
    vi.mocked(mockPaymentRepo.update).mockClear();
    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(
      createDummyPayment('PENDING_OTP', new Date(Date.now() - 5_000)),
    );
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'NOT_FOUND',
      reissueRequired: true,
    });
    await expect(
      makeHandler().execute(
        new VerifyOtpCommand({
          payerId: 'payer-11111111-1111-1111-1111-111111111111',
          key: 'verify-key-durable-window',
          paymentId: 'pay-11111111-1111-1111-1111-111111111111',
          otp: '123456',
        }),
      ),
    ).resolves.toEqual({ error: 'OTP_REISSUE_REQUIRED' });
    expect(mockPaymentRepo.update).not.toHaveBeenCalled();
  });

  it('marks payment EXPIRED and returns OTP_EXPIRED when a legacy Verification reply has no challenge and otpExpiresAt elapsed', async () => {
    vi.mocked(mockPaymentRepo.update).mockClear();
    vi.mocked(mockPaymentRepo.findById).mockResolvedValueOnce(
      createDummyPayment('PENDING_OTP', new Date(Date.now() - 5_000)),
    );
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'NOT_FOUND',
      reissueRequired: false,
    });

    vi.mocked(mockPaymentRepo.findByIdForUpdate).mockResolvedValueOnce(
      createDummyPayment('PENDING_OTP', new Date(Date.now() - 5000)),
    );
    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-not-found-expired',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('error' in result && result.error).toBe('OTP_EXPIRED');
    expect(mockPaymentRepo.update).toHaveBeenCalled();
  });

  it('maps ALREADY_CONSUMED from verification-service to PAYMENT_ALREADY_FINALIZED', async () => {
    vi.mocked(mockVerificationClient.verifyChallenge).mockResolvedValueOnce({
      result: 'ALREADY_CONSUMED',
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new VerifyOtpCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'verify-key-consumed',
        paymentId: 'pay-11111111-1111-1111-1111-111111111111',
        otp: '123456',
      }),
    );

    expect('error' in result && result.error).toBe('PAYMENT_ALREADY_FINALIZED');
  });
});
