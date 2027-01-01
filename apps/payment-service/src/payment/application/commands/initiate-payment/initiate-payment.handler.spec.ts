import { describe, expect, it, vi } from 'vitest';
import type {
  AccountClientPort,
  ObligationGuardRepositoryPort,
  PaymentOperationsRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  TransactionHandle,
  UniversityClientPort,
  VerificationClientPort,
} from '../../ports/payment.ports';
import { InitiatePaymentCommand } from './initiate-payment.command';
import { InitiatePaymentHandler } from './initiate-payment.handler';

describe('InitiatePaymentHandler', () => {
  const dummyTx: TransactionHandle = {};

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyTx)),
  };

  const mockGuardRepo: ObligationGuardRepositoryPort = {
    claim: vi.fn(async () => true),
    release: vi.fn(async () => {}),
    findByObligationId: vi.fn(async () => null),
  };

  const mockPaymentRepo: PaymentRepositoryPort = {
    findById: vi.fn(async () => null),
    findByIdForUpdate: vi.fn(async () => null),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    countRecentIssuances: vi.fn(async () => 0),
  };

  const mockSagaRepo: PaymentSagaRepositoryPort & { now(): Promise<Date> } = {
    now: async () => new Date(),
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

  const mockAccountClient: AccountClientPort = {
    getWallet: vi.fn(async () => ({
      account_id: 'acc-11111111-1111-1111-1111-111111111111',
      posted_balance_vnd: '5000000',
      reserved_vnd: '0',
      available_balance_vnd: '5000000',
      customer_email: 'student@example.com',
      customer_full_name: 'Nguyen Van A',
    })),
    reserveFunds: vi.fn(),
    captureReservation: vi.fn(),
    releaseReservation: vi.fn(),
    getReservation: vi.fn(),
  };

  const mockVerificationClient: VerificationClientPort = {
    createChallenge: vi.fn(async () => ({
      challenge_id: 'chal-123',
      expires_at_iso: new Date(Date.now() + 300000).toISOString(),
      ttl_seconds: 300,
    })),
  };

  const mockUniversityClient: UniversityClientPort = {
    lookupObligation: vi.fn(async () => ({
      kind: 'found' as const,
      obligation: {
        studentId: 'SV001',
        obligationId: 'ob-11111111-1111-1111-1111-111111111111',
        amountVnd: 2000000n,
        version: '1',
        status: 'OPEN' as const,
      },
    })),
  };

  const makeHandler = (otpRateLimiter?: {
    consumeIssuanceQuota: (
      payerId: string,
      limit: number,
      windowSeconds: number,
    ) => Promise<boolean>;
  }) =>
    new InitiatePaymentHandler(
      mockPaymentRepo,
      mockGuardRepo,
      mockSagaRepo,
      mockOpsRepo,
      mockOutbox,
      mockUow,
      mockAccountClient,
      mockVerificationClient,
      mockUniversityClient,
      '2026.1',
      3,
      300,
      300,
      otpRateLimiter,
    );

  it.each([undefined, 'SV002'])(
    'rejects unbound student identity %s before issuance',
    async (studentId) => {
      vi.mocked(mockPaymentRepo.save).mockClear();
      vi.mocked(mockVerificationClient.createChallenge).mockClear();
      vi.mocked(mockUniversityClient.lookupObligation).mockResolvedValueOnce({
        kind: 'found',
        obligation: {
          studentId,
          obligationId: 'ob-11111111-1111-1111-1111-111111111111',
          amountVnd: 2_000_000n,
          version: '1',
          status: 'OPEN',
        },
      });
      const handler = makeHandler();
      const result = await handler.execute(
        new InitiatePaymentCommand({
          payerId: 'payer-11111111-1111-1111-1111-111111111111',
          key: 'wrong-student',
          invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
          studentId: 'SV001',
          termsVersion: '2026.1',
        }),
      );
      expect(result).toEqual({ error: 'INVOICE_NOT_FOUND' });
      expect(mockPaymentRepo.save).not.toHaveBeenCalled();
      expect(mockVerificationClient.createChallenge).not.toHaveBeenCalled();
    },
  );

  it('successfully initiates payment, persisting payment BEFORE calling createChallenge (F-18 / B1)', async () => {
    const callOrder: string[] = [];
    vi.mocked(mockPaymentRepo.save).mockImplementationOnce(async () => {
      callOrder.push('payment.save');
    });
    vi.mocked(mockVerificationClient.createChallenge).mockImplementationOnce(async () => {
      callOrder.push('verification.createChallenge');
      return {
        challenge_id: 'chal-123',
        expires_at_iso: new Date(Date.now() + 300000).toISOString(),
        ttl_seconds: 300,
      };
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-1',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );

    expect('status' in result && result.status).toBe('PENDING_OTP');
    expect('amountVnd' in result && result.amountVnd).toBe('2000000');
    expect(callOrder).toEqual(['payment.save', 'verification.createChallenge']);
    expect(mockPaymentRepo.save).toHaveBeenCalled();
    expect(mockSagaRepo.save).toHaveBeenCalled();
    const savedSaga = vi.mocked(mockSagaRepo.save).mock.calls[0]?.[0];
    expect(savedSaga?.status).toBe('AWAITING_OTP');
    expect(mockVerificationClient.createChallenge).toHaveBeenCalled();
    expect(mockOpsRepo.saveOperation).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
  });

  it('maps gRPC failures on getWallet or createChallenge to DEPENDENCY_UNAVAILABLE (F-21 / B4)', async () => {
    vi.mocked(mockAccountClient.getWallet).mockRejectedValueOnce(new Error('gRPC UNAVAILABLE'));
    const handler = makeHandler();

    const walletErr = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-grpc-1',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );
    expect('error' in walletErr && walletErr.error).toBe('DEPENDENCY_UNAVAILABLE');

    vi.mocked(mockVerificationClient.createChallenge).mockRejectedValueOnce(
      new Error('gRPC DEADLINE_EXCEEDED'),
    );
    const verifyErr = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-grpc-2',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );
    expect('error' in verifyErr && verifyErr.error).toBe('DEPENDENCY_UNAVAILABLE');
  });

  it('rejects initiation if terms version does not match', async () => {
    const handler = makeHandler();
    const result = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-2',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2025.1',
      }),
    );

    expect('error' in result && result.error).toBe('INVALID_TERMS_VERSION');
  });

  it('rejects initiation if available balance is insufficient', async () => {
    vi.mocked(mockAccountClient.getWallet).mockResolvedValueOnce({
      account_id: 'acc-11111111-1111-1111-1111-111111111111',
      posted_balance_vnd: '100000',
      reserved_vnd: '0',
      available_balance_vnd: '100000',
      customer_email: 'student@example.com',
      customer_full_name: 'Nguyen Van A',
    });

    const handler = makeHandler();
    const result = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-3',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );

    expect('error' in result && result.error).toBe('INSUFFICIENT_FUNDS');
  });

  it('rejects initiation if recent issuance rate limit is reached', async () => {
    vi.mocked(mockPaymentRepo.countRecentIssuances).mockResolvedValueOnce(3);

    const handler = makeHandler();
    const result = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-4',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );

    expect('error' in result && result.error).toBe('RATE_LIMITED');
  });

  it('rejects initiation if obligation guard is already occupied by an active payment', async () => {
    vi.mocked(mockGuardRepo.findByObligationId).mockResolvedValueOnce('pay-other');

    const handler = makeHandler();
    const result = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-5',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );

    expect('error' in result && result.error).toBe('INVOICE_ALREADY_PAID');
  });

  it('enforces Redis otpRateLimiter quota and fails closed when Redis limiter throws', async () => {
    const consumeIssuanceQuota = vi.fn(async () => false);
    const handler = makeHandler({ consumeIssuanceQuota });

    const limited = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-redis-rl',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );
    expect('error' in limited && limited.error).toBe('RATE_LIMITED');

    consumeIssuanceQuota.mockRejectedValueOnce(new Error('Redis connection refused'));
    const failedClosed = await handler.execute(
      new InitiatePaymentCommand({
        payerId: 'payer-11111111-1111-1111-1111-111111111111',
        key: 'idemp-key-redis-down',
        invoiceId: 'ob-11111111-1111-1111-1111-111111111111',
        studentId: 'SV001',
        termsVersion: '2026.1',
      }),
    );
    expect('error' in failedClosed && failedClosed.error).toBe('DEPENDENCY_UNAVAILABLE');
  });
});
