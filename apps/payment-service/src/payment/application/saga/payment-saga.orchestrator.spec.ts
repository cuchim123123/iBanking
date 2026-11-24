import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { CaptureResult, ReservationResult } from '@ibanking/contracts';
import { Payment, PaymentSaga } from '../../domain';
import type {
  AccountClientPort,
  LedgerClientPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  UniversityClientPort,
} from '../ports/payment.ports';
import { PaymentSagaOrchestrator } from './payment-saga.orchestrator';

describe('PaymentSagaOrchestrator', () => {
  const dummyClient = {} as unknown as PoolClient;

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyClient)),
  };

  const createPayment = (
    status: 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' = 'PROCESSING',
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
      requestEnvelope: {
        obligationId: 'ob-11111111-1111-1111-1111-111111111111',
        expectedVersion: '1',
        amountVnd: '2000000',
        currency: 'VND',
        acceptUntil: new Date(Date.now() + 900000).toISOString(),
      },
      requestFingerprint: 'f'.repeat(64),
    });
  };

  const createMockServices = () => {
    let currentPayment = createPayment('PROCESSING');

    const paymentRepo: PaymentRepositoryPort = {
      findById: vi.fn(async () => currentPayment),
      findByIdForUpdate: vi.fn(async () => currentPayment),
      save: vi.fn(async (p) => {
        currentPayment = p;
      }),
      update: vi.fn(async (p) => {
        currentPayment = p;
      }),
      countRecentIssuances: vi.fn(async () => 0),
    };

    const guardRepo: ObligationGuardRepositoryPort = {
      claim: vi.fn(async () => true),
      release: vi.fn(async () => {}),
      findByObligationId: vi.fn(async () => null),
    };

    const sagaRepo: PaymentSagaRepositoryPort = {
      findById: vi.fn(async () => null),
      save: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      claimNextRunnable: vi.fn(async () => null),
    };

    const outbox: PaymentOutboxPort = {
      append: vi.fn(async () => {}),
    };

    const accountClient: AccountClientPort = {
      getWallet: vi.fn(),
      reserveFunds: vi.fn(async () => ({
        result: ReservationResult.SUCCESS,
        reservation_id: 'res-1',
        resulting_available_vnd: '3000000',
      })),
      captureReservation: vi.fn(async () => ({
        result: CaptureResult.SUCCESS,
        captured_amount_vnd: '2000000',
        captured_at_iso: new Date().toISOString(),
      })),
      releaseReservation: vi.fn(async () => ({
        result: 1,
        released_at_iso: new Date().toISOString(),
      })),
      getReservation: vi.fn(),
    };

    const ledgerClient: LedgerClientPort = {
      postCaptureJournal: vi.fn(async () => ({
        journal_id: 'jour-1',
        already_posted: false,
        posted_at_iso: new Date().toISOString(),
      })),
      getJournal: vi.fn(),
    };

    const universityClient: UniversityClientPort = {
      lookupObligation: vi.fn(async () => ({
        kind: 'found' as const,
        obligation: {
          obligationId: 'ob-11111111-1111-1111-1111-111111111111',
          amountVnd: 2000000n,
          version: '1',
          status: 'OPEN' as const,
        },
      })),
      submitPayment: vi.fn(async () => ({
        outcome: 'ACCEPTED' as const,
        settlementId: 'settle-1',
      })),
      inquirePayment: vi.fn(async () => ({
        outcome: 'ACCEPTED' as const,
        settlementId: 'settle-1',
      })),
      closePayment: vi.fn(async () => ({
        outcome: 'CLOSED' as const,
        code: 'EXPIRED',
      })),
    };

    const orchestrator = new PaymentSagaOrchestrator(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      mockUow,
      accountClient,
      ledgerClient,
      universityClient,
      'test-bank',
      900,
    );

    return {
      orchestrator,
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      accountClient,
      ledgerClient,
      universityClient,
      getPayment: () => currentPayment,
    };
  };

  it('executes complete end-to-end happy path across all steps to SUCCEEDED', async () => {
    const services = createMockServices();
    const saga = PaymentSaga.create({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    // Step 1: REVALIDATE -> DISPATCH_UNIVERSITY
    const step1 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step1).toBe(true);
    expect(saga.currentStep).toBe('DISPATCH_UNIVERSITY');
    expect(services.guardRepo.claim).toHaveBeenCalled();
    expect(services.accountClient.reserveFunds).toHaveBeenCalled();

    // Step 2: DISPATCH_UNIVERSITY -> CAPTURE_ACCOUNT
    const step2 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step2).toBe(true);
    expect(saga.currentStep).toBe('CAPTURE_ACCOUNT');
    expect(services.universityClient.submitPayment).toHaveBeenCalled();

    // Step 3: CAPTURE_ACCOUNT -> POST_LEDGER (Account-first capture!)
    const step3 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step3).toBe(true);
    expect(saga.currentStep).toBe('POST_LEDGER');
    expect(services.accountClient.captureReservation).toHaveBeenCalled();

    // Step 4: POST_LEDGER -> FINALIZATION (Ledger posting!)
    const step4 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step4).toBe(true);
    expect(saga.currentStep).toBe('FINALIZATION');
    expect(services.ledgerClient.postCaptureJournal).toHaveBeenCalled();

    // Step 5: FINALIZATION -> COMPLETED (Retains obligation guard permanently on SUCCEEDED per INV-002)
    const step5 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step5).toBe(true);
    expect(saga.status).toBe('COMPLETED');
    expect(services.guardRepo.release).not.toHaveBeenCalled();
    expect(services.getPayment().status).toBe('SUCCEEDED');
    expect(services.outbox.append).toHaveBeenCalled();
  });

  it('releases obligation guard and fails saga if account reservation reports INSUFFICIENT_FUNDS', async () => {
    const services = createMockServices();
    vi.mocked(services.accountClient.reserveFunds).mockResolvedValueOnce({
      result: ReservationResult.INSUFFICIENT_FUNDS,
      reservation_id: '',
      resulting_available_vnd: '0',
    });

    const saga = PaymentSaga.create({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    const success = await services.orchestrator.executeStepWithSaga(saga);
    expect(success).toBe(false);
    expect(saga.status).toBe('FAILED');
    expect(services.guardRepo.release).toHaveBeenCalled();
    expect(services.getPayment().status).toBe('FAILED');
  });

  it('fails revalidation without calling reserveFunds if obligation guard is already claimed by concurrent payment', async () => {
    const services = createMockServices();
    vi.mocked(services.guardRepo.claim).mockResolvedValueOnce(false); // occupied!

    const saga = PaymentSaga.create({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    const success = await services.orchestrator.executeStepWithSaga(saga);
    expect(success).toBe(false);
    expect(saga.status).toBe('FAILED');
    expect(services.accountClient.reserveFunds).not.toHaveBeenCalled();
    expect(services.getPayment().status).toBe('FAILED');
  });

  it('compensates and releases reservation when University rejects settlement', async () => {
    const services = createMockServices();
    vi.mocked(services.universityClient.submitPayment).mockResolvedValueOnce({
      outcome: 'REJECTED',
      code: 'ALREADY_PAID',
    });

    const saga = PaymentSaga.create({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });

    // Step 1: DISPATCH -> COMPENSATE_RELEASE
    await services.orchestrator.executeStepWithSaga(saga);
    expect(saga.status).toBe('COMPENSATING');
    expect(saga.currentStep).toBe('COMPENSATE_RELEASE');

    // Step 2: COMPENSATE_RELEASE -> FAILED
    await services.orchestrator.executeStepWithSaga(saga);
    expect(saga.status).toBe('FAILED');
    expect(services.accountClient.releaseReservation).toHaveBeenCalled();
    expect(services.guardRepo.release).toHaveBeenCalled();
    expect(services.getPayment().status).toBe('FAILED');
  });

  it('forward recovers after crash between Account capture and Ledger posting', async () => {
    const services = createMockServices();
    // Simulate crash after Account capture: saga state was persisted at POST_LEDGER
    const saga = PaymentSaga.reconstitute({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      currentStep: 'POST_LEDGER',
      status: 'RUNNING',
      claimToken: null,
      leaseUntil: null,
      attempts: 1,
      nextAttemptAt: new Date(),
      payload: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Resuming: executes POST_LEDGER
    const step1 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step1).toBe(true);
    expect(saga.currentStep).toBe('FINALIZATION');
    expect(services.ledgerClient.postCaptureJournal).toHaveBeenCalled();

    // Then FINALIZATION
    const step2 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step2).toBe(true);
    expect(saga.status).toBe('COMPLETED');
    expect(services.getPayment().status).toBe('SUCCEEDED');
  });

  it('retains hold and schedules retry on QUEUED University response without premature release', async () => {
    const services = createMockServices();
    vi.mocked(services.universityClient.submitPayment).mockResolvedValueOnce({
      outcome: 'QUEUED',
    });

    const saga = PaymentSaga.create({
      id: 'pay-11111111-1111-1111-1111-111111111111',
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });

    await services.orchestrator.executeStepWithSaga(saga);
    expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');
    expect(saga.status).toBe('RUNNING');
    expect(services.accountClient.releaseReservation).not.toHaveBeenCalled();
  });
});
