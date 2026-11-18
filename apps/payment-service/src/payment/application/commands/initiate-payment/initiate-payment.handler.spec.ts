import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import type {
  AccountClientPort,
  ObligationGuardRepositoryPort,
  PaymentOperationsRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  UniversityClientPort,
  VerificationClientPort,
} from '../../ports/payment.ports';
import { InitiatePaymentCommand } from './initiate-payment.command';
import { InitiatePaymentHandler } from './initiate-payment.handler';

describe('InitiatePaymentHandler', () => {
  const dummyClient = {} as unknown as PoolClient;

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyClient)),
    read: vi.fn(async () => [{ count: 0 }] as unknown as never[]),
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
    verifyChallenge: vi.fn(),
  };

  const mockUniversityClient: UniversityClientPort = {
    lookupObligation: vi.fn(async () => ({
      kind: 'found' as const,
      obligation: {
        obligationId: 'ob-11111111-1111-1111-1111-111111111111',
        amountVnd: 2000000n,
        version: '1',
        status: 'OPEN' as const,
      },
    })),
    submitPayment: vi.fn(),
    inquirePayment: vi.fn(),
    closePayment: vi.fn(),
  };

  const makeHandler = () =>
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
    );

  it('successfully initiates payment, creating payment, saga, challenge, and outbox event', async () => {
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
    expect(mockPaymentRepo.save).toHaveBeenCalled();
    expect(mockSagaRepo.save).toHaveBeenCalled();
    expect(mockVerificationClient.createChallenge).toHaveBeenCalled();
    expect(mockOpsRepo.saveOperation).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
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
    vi.mocked(mockUow.read).mockResolvedValueOnce([{ count: 3 }] as unknown as never[]);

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
});
