import {
  acceptedUniversityEvidence,
  fixtureJournalId,
  participantOwnerFixture,
  prepareUniversityHold,
} from '../../../../../../tests/support/university-evidence-fixture';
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
import { grpcSagaFixture } from '../../../../../../tests/support/grpc-saga-fixture';

describe('PaymentSagaOrchestrator', () => {
  const dummyClient = {} as unknown as PoolClient;

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work(dummyClient)),
  };

  const createPayment = (
    status: 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' = 'PROCESSING',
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
    let currentSaga: PaymentSaga | null = null;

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
      findById: vi.fn(async () => currentSaga),
      findByIdForUpdate: vi.fn(async () => currentSaga),
      save: vi.fn(async (saga) => {
        currentSaga = saga;
      }),
      update: vi.fn(async (saga) => {
        currentSaga = saga;
      }),
      claimNextRunnable: vi.fn(async () => null),
    };

    const outbox: PaymentOutboxPort = {
      append: vi.fn(async () => {}),
    };

    const accountClient: AccountClientPort = {
      getWallet: vi.fn(),
      reserveFunds: vi.fn(async () => ({
        result: ReservationResult.SUCCESS,
        reservation_id: currentPayment.id,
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
        journal_id: fixtureJournalId,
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
    };

    const owners = { inquire: vi.fn(participantOwnerFixture(currentPayment).inquire) };
    const orchestrator = grpcSagaFixture(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      mockUow,
      accountClient,
      ledgerClient,
      universityClient,
      'test-bank',

      owners,
    );

    return {
      orchestrator: {
        executeStepWithSaga: async (saga: PaymentSaga) => {
          currentSaga ??= saga;
          return orchestrator.executeStepWithSaga(saga);
        },
      },
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      accountClient,
      ledgerClient,
      universityClient,
      owners,
      getPayment: () => currentPayment,
    };
  };

  it('resumes the historical capture and ledger steps with bound acceptance', async () => {
    const services = createMockServices();
    const saga = PaymentSaga.create({
      now: new Date(),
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

    const accepted = services.getPayment();
    expect(
      accepted.recordUniversityEvidence(
        {
          outcome: 'ACCEPTED',
          settlementId: 'fixture-settlement',
          paymentId: accepted.id,
          bankId: 'test-bank',
          requestFingerprint: accepted.requestFingerprint!,
          recordedAt: new Date().toISOString(),
        },
        'test-bank',
        true,
      ),
    ).toBe('APPLIED');
    saga.transitionTo('CAPTURE_ACCOUNT', undefined, new Date());

    // Step 3: CAPTURE_ACCOUNT -> AWAITING_LEDGER_REPLY (Account-first capture!)
    const step3 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step3).toBe(true);
    expect(saga.currentStep).toBe('AWAITING_LEDGER_REPLY');
    expect(services.accountClient.captureReservation).toHaveBeenCalled();

    // Step 4: POST_LEDGER -> FINALIZATION (Ledger posting!)
    const step4 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step4).toBe(true);
    expect(saga.currentStep).toBe('FINALIZATION');
    expect(services.ledgerClient.postCaptureJournal).toHaveBeenCalled();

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
      now: new Date(),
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
      now: new Date(),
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
    const saga = PaymentSaga.create({
      now: new Date(),
      id: services.getPayment().id,
      payload: {},
      initialStep: 'REVALIDATE',
    });
    await services.orchestrator.executeStepWithSaga(saga);
    const rejected = services.getPayment();
    expect(
      rejected.recordUniversityEvidence(
        {
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
          paymentId: rejected.id,
          bankId: 'test-bank',
          requestFingerprint: rejected.requestFingerprint!,
          recordedAt: new Date().toISOString(),
        },
        'test-bank',
        true,
      ),
    ).toBe('APPLIED');
    saga.markCompensating('ALREADY_PAID', new Date());

    // Step 2: COMPENSATE_RELEASE -> FAILED
    await services.orchestrator.executeStepWithSaga(saga);
    expect(saga.status).toBe('FAILED');
    expect(services.accountClient.releaseReservation).toHaveBeenCalled();
    expect(services.guardRepo.release).toHaveBeenCalled();
    expect(services.getPayment().status).toBe('FAILED');
  });

  it('forward recovers after crash between Account capture and Ledger posting', async () => {
    const services = createMockServices();
    const payment = services.getPayment();
    prepareUniversityHold(payment, 'test-bank');
    payment.recordUniversityEvidence(
      acceptedUniversityEvidence(payment, 'test-bank'),
      'test-bank',
      true,
    );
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

    // Resuming: dispatches POST_LEDGER and applies the reply
    const step1 = await services.orchestrator.executeStepWithSaga(saga);
    expect(step1).toBe(true);
    expect(saga.currentStep).toBe('FINALIZATION');
    expect(services.ledgerClient.postCaptureJournal).toHaveBeenCalled();

    // Ledger reply finalizes the payment atomically.
    expect(saga.status).toBe('COMPLETED');
    expect(services.getPayment().status).toBe('SUCCEEDED');
  });

  it('does not borrow the replacement lease when an older worker fails', async () => {
    const services = createMockServices();
    const original = PaymentSaga.create({
      now: new Date(),
      id: services.getPayment().id,
      payload: {},
      initialStep: 'REVALIDATE',
    });
    original.acquireLease('original-worker', 1000, new Date('2026-12-06T10:00:00Z'));
    original.commitVersion();
    const replacement = PaymentSaga.create({
      now: new Date(),
      id: original.id,
      payload: {},
      initialStep: 'REVALIDATE',
    });
    replacement.acquireLease('replacement-worker', 1000, new Date('2026-12-06T10:00:10Z'));
    replacement.commitVersion();
    replacement.commitVersion();
    await services.sagaRepo.save(replacement, dummyClient);
    vi.mocked(services.universityClient.lookupObligation).mockRejectedValueOnce(
      new Error('lost reply'),
    );

    expect(await services.orchestrator.executeStepWithSaga(original)).toBe(false);
    expect(services.sagaRepo.update).not.toHaveBeenCalled();
    expect(replacement.claimToken).toBe('replacement-worker');
    expect(replacement.status).toBe('RUNNING');
  });

  it('stalls a persisted ledger retry until Account can prove capture', async () => {
    const services = createMockServices();
    const payment = services.getPayment();
    prepareUniversityHold(payment, 'test-bank');
    payment.recordUniversityEvidence(
      acceptedUniversityEvidence(payment, 'test-bank'),
      'test-bank',
      true,
    );
    const saga = PaymentSaga.create({
      now: new Date(),
      id: payment.id,
      payload: {},
      initialStep: 'AWAITING_LEDGER_REPLY',
    });
    saga.recordDispatchedCommand('legacy-ledger', new Date());
    services.owners.inquire.mockResolvedValue(null);

    expect(await services.orchestrator.executeStepWithSaga(saga)).toBe(false);
    expect(saga.status).toBe('STALLED');
    expect(saga.activeCommandId).toBe('legacy-ledger');
    expect(services.ledgerClient.postCaptureJournal).not.toHaveBeenCalled();
  });

  it('stalls legacy capture without bound University evidence', async () => {
    const services = createMockServices();
    const saga = PaymentSaga.create({
      now: new Date(),
      id: services.getPayment().id,
      payload: {},
      initialStep: 'CAPTURE_ACCOUNT',
    });
    expect(await services.orchestrator.executeStepWithSaga(saga)).toBe(false);
    expect(saga.status).toBe('STALLED');
    expect(services.accountClient.captureReservation).not.toHaveBeenCalled();
  });
});
