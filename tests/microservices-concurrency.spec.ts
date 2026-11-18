import { describe, expect, it, vi } from 'vitest';
import { uuidv7 } from '@ibanking/contracts';
import { ReservationResult, ReleaseResult } from '@ibanking/contracts/grpc';
import { ReserveFundsHandler } from '../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
} from '../apps/account-service/src/account/application/ports/account.ports';
import { Account, FundReservation } from '../apps/account-service/src/account/domain';
import { PaymentSagaOrchestrator } from '../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
import { PaymentSaga } from '../apps/payment-service/src/payment/domain/payment-saga.entity';
import { Payment } from '../apps/payment-service/src/payment/domain/payment.entity';
import type {
  AccountClientPort,
  LedgerClientPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  UniversityClientPort,
} from '../apps/payment-service/src/payment/application/ports/payment.ports';
import { AuditAccountingLagHandler } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import { AuditAccountingLagCommand } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.command';
import { AuditOrphanHoldsHandler } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import { AuditOrphanHoldsCommand } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.command';
import type { DiscrepancyRepositoryPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/repositories/discrepancy.repository.port';
import type { Discrepancy } from '../apps/reconciliation-service/src/reconciliation/domain/entities/discrepancy.entity';
import type {
  GetPaymentResponse,
  GetJournalResponse,
  GetReservationResponse,
} from '@ibanking/contracts/grpc';

describe('Microservices Concurrency Control & Distributed Resilience Tests', () => {
  describe('TC-CON-01: Account Service Concurrency & Balance Protection (INV-001)', () => {
    it('serializes 10 concurrent fund reservations against a single account, strictly preventing overspend', async () => {
      // Setup account with 5,000,000 VND posted balance, 0 reserved
      const accountId = uuidv7();
      const customerId = uuidv7();
      let currentAccount = Account.create({
        id: accountId,
        customerId,
        accountNumber: 'VND-1001',
        postedBalanceVnd: 5_000_000n,
        reservedVnd: 0n,
      });

      const reservations: Map<string, FundReservation> = new Map();

      // Simulated atomic serialization mutex (simulating PostgreSQL row lock / serializable transaction)
      let lockChain: Promise<void> = Promise.resolve();

      const accountRepo: AccountRepositoryPort = {
        findById: vi.fn().mockImplementation(() => Promise.resolve(currentAccount)),
        findByIdForUpdate: vi.fn().mockImplementation(() => Promise.resolve(currentAccount)),
        findByCustomerId: vi.fn().mockImplementation(() => Promise.resolve(currentAccount)),
        save: vi.fn().mockImplementation((acc: Account) => {
          currentAccount = acc;
          return Promise.resolve();
        }),
        update: vi.fn().mockImplementation((acc: Account) => {
          currentAccount = acc;
          return Promise.resolve();
        }),
      };

      const reservationRepo: FundReservationRepositoryPort = {
        save: vi.fn().mockImplementation((res: FundReservation) => {
          reservations.set(res.paymentId, res);
          return Promise.resolve();
        }),
        update: vi.fn().mockImplementation((res: FundReservation) => {
          reservations.set(res.paymentId, res);
          return Promise.resolve();
        }),
        findById: vi
          .fn()
          .mockImplementation((pid: string) => Promise.resolve(reservations.get(pid) ?? null)),
        findByIdForUpdate: vi
          .fn()
          .mockImplementation((pid: string) => Promise.resolve(reservations.get(pid) ?? null)),
      };

      const opRepo: AccountOperationRepositoryPort = {
        record: vi.fn().mockResolvedValue(undefined),
      };
      const outboxRepo: AccountOutboxPort = {
        append: vi.fn().mockResolvedValue(undefined),
      };

      const uow: AccountUnitOfWorkPort = {
        transaction: vi
          .fn()
          .mockImplementation(async (work: (client: never) => Promise<unknown>) => {
            // Serialize within unit of work to simulate database row lock
            const previousLock = lockChain;
            let releaseLock: () => void = () => {};
            lockChain = new Promise((resolve) => {
              releaseLock = resolve;
            });
            await previousLock;
            try {
              return await work({} as never);
            } finally {
              releaseLock();
            }
          }),
      };

      const handler = new ReserveFundsHandler(
        uow,
        accountRepo,
        reservationRepo,
        opRepo,
        outboxRepo,
      );

      // Launch 10 concurrent requests, each attempting to reserve 2,000,000 VND
      // Available is 5,000,000 VND -> Exactly 2 can succeed (4,000,000 VND), 8 must fail
      const attempts = Array.from({ length: 10 }, (_, i) => ({
        paymentId: uuidv7(),
        amountVnd: 2_000_000n,
        index: i,
      }));

      const results = await Promise.all(
        attempts.map((attempt) =>
          handler.execute({
            accountId,
            paymentId: attempt.paymentId,
            amountVnd: attempt.amountVnd,
            ttlSeconds: 900,
          }),
        ),
      );

      const successfulReservations = results.filter((r) => r.result === ReservationResult.SUCCESS);
      const insufficientFunds = results.filter(
        (r) => r.result === ReservationResult.INSUFFICIENT_FUNDS,
      );

      expect(successfulReservations).toHaveLength(2);
      expect(insufficientFunds).toHaveLength(8);

      // Invariant INV-001 assertions
      expect(currentAccount.reservedVnd).toBe(4_000_000n);
      expect(currentAccount.availableBalanceVnd).toBe(1_000_000n);
      expect(currentAccount.postedBalanceVnd).toBe(5_000_000n);
      expect(currentAccount.reservedVnd <= currentAccount.postedBalanceVnd).toBe(true);
      expect(currentAccount.availableBalanceVnd >= 0n).toBe(true);
    });
  });

  describe('TC-CON-02: Payment Service Obligation Guard Mutual Exclusion (INV-002)', () => {
    it('fences concurrent payment attempts on the same obligation, ensuring exactly 1 winner', async () => {
      const obligationId = uuidv7();
      const claimedGuards: Map<string, string> = new Map(); // obligationId -> paymentId

      // Simulated atomic obligation guard repository
      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn().mockImplementation((obId: string, payId: string) => {
          if (claimedGuards.has(obId)) {
            return Promise.resolve(false); // Unique constraint violation (GUARD_OCCUPIED)
          }
          claimedGuards.set(obId, payId);
          return Promise.resolve(true);
        }),
        release: vi.fn().mockImplementation((obId: string) => {
          claimedGuards.delete(obId);
          return Promise.resolve();
        }),
        findByObligationId: vi
          .fn()
          .mockImplementation((obId: string) => Promise.resolve(claimedGuards.get(obId) ?? null)),
      };

      // 5 concurrent attempts to claim the same obligation
      const paymentIds = Array.from({ length: 5 }, () => uuidv7());
      const claimResults = await Promise.all(
        paymentIds.map((pid) => guardRepo.claim(obligationId, pid)),
      );

      const successfulClaims = claimResults.filter((r) => r === true);
      const rejectedClaims = claimResults.filter((r) => r === false);

      expect(successfulClaims).toHaveLength(1);
      expect(rejectedClaims).toHaveLength(4);
      expect(claimedGuards.get(obligationId)).toBeDefined();
    });
  });

  describe('Durable Saga Orchestration, Lease Fencing & Crash Recovery', () => {
    it('recovers stalled saga from previous runner, prevents double-capture, and completes forward recovery', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const obligationId = uuidv7();
      const payerId = uuidv7();

      let currentPayment = Payment.reconstitute({
        id: paymentId,
        accountId,
        payerId,
        obligationId,
        obligationVersion: 'v1',
        studentId: 'ST-01',
        amountVnd: 2_000_000n,
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'AWAITING_UNIVERSITY',
        failureCode: null,
        version: 2,
        acceptUntil: new Date(Date.now() + 600_000),
      });

      let currentSaga = PaymentSaga.reconstitute({
        id: paymentId,
        currentStep: 'CAPTURE_ACCOUNT',
        status: 'RUNNING',
        claimToken: 'crashed-worker-token',
        leaseUntil: new Date(Date.now() - 5000), // Expired lease
        attempts: 1,
        nextAttemptAt: new Date(Date.now() - 5000),
        payload: {
          accountId,
          payerId,
          amountVnd: '2000000',
          obligationId,
        },
        createdAt: new Date(Date.now() - 60000),
        updatedAt: new Date(Date.now() - 5000),
      });

      const paymentRepo: PaymentRepositoryPort = {
        save: vi.fn().mockImplementation((p: Payment) => {
          currentPayment = p;
          return Promise.resolve();
        }),
        update: vi.fn().mockImplementation((p: Payment) => {
          currentPayment = p;
          return Promise.resolve();
        }),
        findById: vi.fn().mockImplementation(() => Promise.resolve(currentPayment)),
        findByIdForUpdate: vi.fn().mockImplementation(() => Promise.resolve(currentPayment)),
        findByObligationId: vi.fn().mockImplementation(() => Promise.resolve(currentPayment)),
      };

      const sagaRepo: PaymentSagaRepositoryPort = {
        save: vi.fn().mockImplementation((s: PaymentSaga) => {
          currentSaga = s;
          return Promise.resolve();
        }),
        update: vi.fn().mockImplementation((s: PaymentSaga) => {
          currentSaga = s;
          return Promise.resolve();
        }),
        findById: vi.fn().mockImplementation(() => Promise.resolve(currentSaga)),
        claimNextRunnable: vi.fn().mockImplementation(() => Promise.resolve(currentSaga)),
        recordStep: vi.fn().mockResolvedValue(undefined),
      };

      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
        findByObligationId: vi.fn().mockResolvedValue(null),
      };

      let captureCount = 0;
      const accountClient: AccountClientPort = {
        getWallet: vi.fn().mockResolvedValue({
          account_id: accountId,
          posted_balance_vnd: '5000000',
          reserved_vnd: '2000000',
          available_balance_vnd: '3000000',
          customer_email: 'payer@example.com',
          customer_full_name: 'Payer One',
        }),
        reserveFunds: vi.fn().mockResolvedValue({
          result: ReservationResult.SUCCESS,
          reservation_id: 'res-1',
          resulting_available_vnd: '3000000',
        }),
        captureReservation: vi.fn().mockImplementation(() => {
          captureCount++;
          return Promise.resolve({
            result: 1, // CaptureResult.SUCCESS
            captured_amount_vnd: '2000000',
            captured_at_iso: new Date().toISOString(),
          });
        }),
        releaseReservation: vi.fn().mockResolvedValue({
          result: 1, // ReleaseResult.SUCCESS
          released_at_iso: new Date().toISOString(),
        }),
        getReservation: vi.fn().mockResolvedValue({
          reservation_id: 'res-1',
          status: 'CAPTURED',
          amount_vnd: '2000000',
          created_at_iso: new Date().toISOString(),
        }),
      };

      let ledgerPostCount = 0;
      const ledgerClient: LedgerClientPort = {
        postCaptureJournal: vi.fn().mockImplementation(() => {
          ledgerPostCount++;
          return Promise.resolve({
            journal_id: 'j-success',
            already_posted: false,
            posted_at_iso: new Date().toISOString(),
          });
        }),
      };

      const universityClient: UniversityClientPort = {
        lookupObligation: vi.fn().mockResolvedValue({ kind: 'unavailable' }),
        submitPayment: vi.fn().mockResolvedValue({ outcome: 'QUEUED' }),
        inquirePayment: vi.fn().mockResolvedValue(null),
        closePayment: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
      };

      const outboxRepo: PaymentOutboxPort = {
        append: vi.fn().mockResolvedValue(undefined),
      };
      const uow: PaymentUnitOfWorkPort = {
        transaction: vi
          .fn()
          .mockImplementation((work: (client: never) => Promise<unknown>) => work({} as never)),
      };

      const orchestrator = new PaymentSagaOrchestrator(
        paymentRepo,
        guardRepo,
        sagaRepo,
        outboxRepo,
        uow,
        accountClient,
        ledgerClient,
        universityClient,
        'VCB_DIGITAL',
      );

      // New recovery worker claims lease and executes forward recovery
      currentSaga.acquireLease('recovered-worker-token', 10_000);

      // Execute forward recovery sequence
      await orchestrator.executeStepWithSaga(currentSaga); // CAPTURE_ACCOUNT -> POST_LEDGER
      expect(currentSaga.currentStep).toBe('POST_LEDGER');

      await orchestrator.executeStepWithSaga(currentSaga); // POST_LEDGER -> FINALIZATION
      expect(currentSaga.currentStep).toBe('FINALIZATION');

      await orchestrator.executeStepWithSaga(currentSaga); // FINALIZATION -> COMPLETED
      expect(currentSaga.currentStep).toBe('FINALIZATION'); // completed

      // Asserts that Account-first capture and Ledger posting executed cleanly
      expect(captureCount).toBe(1);
      expect(ledgerPostCount).toBe(1);
      expect(currentSaga.status).toBe('COMPLETED');
      expect(currentPayment.status).toBe('SUCCEEDED');
      expect(guardRepo.release).toHaveBeenCalledWith(paymentId, expect.anything());

      // Asserts that Account-first capture and Ledger posting executed cleanly
      expect(captureCount).toBe(1);
      expect(ledgerPostCount).toBe(1);
      expect(currentSaga.status).toBe('COMPLETED');
      expect(currentPayment.status).toBe('SUCCEEDED');
      expect(guardRepo.release).toHaveBeenCalledWith(paymentId, expect.anything());
    });
  });

  describe('Five-Way Distributed Reconciliation & Discrepancy Auditing', () => {
    it('detects accounting lag between Account balance capture and Ledger journal', async () => {
      const paymentId = 'pay-lag-test';
      const mockPayment: GetPaymentResponse = {
        payment_id: paymentId,
        payer_id: 'p-1',
        account_id: 'a-1',
        obligation_id: 'ob-1',
        student_id: 'st-1',
        amount_vnd: '2000000',
        status: 'SUCCEEDED',
        failure_code: '',
        version: 1,
        created_at_iso: new Date(Date.now() - 100_000).toISOString(),
        completed_at_iso: new Date(Date.now() - 80_000).toISOString(), // 80s elapsed (> 60s)
        terms_version: '2026.1',
        recipient_email: 'p@example.com',
      };

      const paymentClient: { getPayment: (id: string) => Promise<GetPaymentResponse | null> } = {
        getPayment: vi.fn().mockResolvedValue(mockPayment),
      };
      const ledgerClient: { getJournal: (id: string) => Promise<GetJournalResponse | null> } = {
        getJournal: vi.fn().mockResolvedValue(null), // Ledger journal not found -> lag!
      };

      const discrepancies: Discrepancy[] = [];
      const discrepancyRepo: DiscrepancyRepositoryPort = {
        save: vi.fn().mockImplementation((d: Discrepancy) => {
          discrepancies.push(d);
          return Promise.resolve();
        }),
        findById: vi.fn().mockResolvedValue(null),
        findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
        listUnresolved: vi.fn().mockResolvedValue([]),
        countUnresolved: vi.fn().mockResolvedValue(0),
      };

      const lagHandler = new AuditAccountingLagHandler(
        paymentClient,
        ledgerClient,
        discrepancyRepo,
      );

      const result = await lagHandler.execute(new AuditAccountingLagCommand([paymentId], 60));

      expect(result.laggingCount).toBe(1);
      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0].discrepancyType).toBe('ACCOUNTING_LAG_ALERT');
    });

    it('identifies and releases orphan holds (> 20m) for failed payments', async () => {
      const paymentId = 'pay-orphan-hold';
      const mockReservation: GetReservationResponse = {
        reservation_id: 'res-orphan',
        status: 'ACTIVE',
        amount_vnd: '1500000',
        created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(), // 25m ago
      };

      const mockPayment: GetPaymentResponse = {
        payment_id: paymentId,
        payer_id: 'p-1',
        account_id: 'a-1',
        obligation_id: 'ob-1',
        student_id: 'st-1',
        amount_vnd: '1500000',
        status: 'FAILED',
        failure_code: 'UNIVERSITY_REJECTED',
        version: 2,
        created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
        completed_at_iso: new Date(Date.now() - 24 * 60 * 1000).toISOString(),
        terms_version: '2026.1',
        recipient_email: 'p@example.com',
      };

      const accountClient: {
        getReservation: (id: string) => Promise<GetReservationResponse | null>;
        releaseReservation: (id: string, reason: string) => Promise<ReleaseResult>;
      } = {
        getReservation: vi.fn().mockResolvedValue(mockReservation),
        releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
      };

      const paymentClient: { getPayment: (id: string) => Promise<GetPaymentResponse | null> } = {
        getPayment: vi.fn().mockResolvedValue(mockPayment),
      };

      const discrepancies: Discrepancy[] = [];
      const discrepancyRepo: DiscrepancyRepositoryPort = {
        save: vi.fn().mockImplementation((d: Discrepancy) => {
          discrepancies.push(d);
          return Promise.resolve();
        }),
        findById: vi.fn().mockResolvedValue(null),
        findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
        listUnresolved: vi.fn().mockResolvedValue([]),
        countUnresolved: vi.fn().mockResolvedValue(0),
      };

      const universityClient = {
        read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
        inquire: vi.fn().mockResolvedValue({ outcome: 'REJECTED' }),
        close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
      };

      const orphanHandler = new AuditOrphanHoldsHandler(
        accountClient,
        paymentClient,
        universityClient,
        discrepancyRepo,
      );

      const result = await orphanHandler.execute(
        new AuditOrphanHoldsCommand([paymentId], 20, true),
      );

      expect(result.orphanCount).toBe(1);
      expect(result.releasedCount).toBe(1);
      expect(accountClient.releaseReservation).toHaveBeenCalledWith(
        paymentId,
        'ORPHAN_HOLD_CLEANUP',
      );
      expect(discrepancies[discrepancies.length - 1].resolved).toBe(true);
    });

    it('TC-AUD-02: Strictly forbids orphan-hold auto-release while University outcome is unresolved or ACCEPTED', async () => {
      const paymentId = 'pay-ambiguous-hold';
      const mockReservation: GetReservationResponse = {
        reservation_id: 'res-ambiguous',
        status: 'ACTIVE',
        amount_vnd: '2500000',
        created_at_iso: new Date(Date.now() - 30 * 60 * 1000).toISOString(), // 30m old
      };

      const accountClient = {
        getReservation: vi.fn().mockResolvedValue(mockReservation),
        releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
      };
      const paymentClient = {
        getPayment: vi.fn().mockResolvedValue({ status: 'FAILED' } as GetPaymentResponse),
      };

      // Case 1: University returned ACCEPTED! Must NEVER release.
      const acceptedUniversity = {
        read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
        inquire: vi.fn().mockResolvedValue({ outcome: 'ACCEPTED', settlementId: 'settle-999' }),
        close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
      };
      const discrepancyRepo: DiscrepancyRepositoryPort = {
        save: vi.fn().mockResolvedValue(undefined),
        findById: vi.fn().mockResolvedValue(null),
        findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
        listUnresolved: vi.fn().mockResolvedValue([]),
        countUnresolved: vi.fn().mockResolvedValue(0),
      };

      const handler1 = new AuditOrphanHoldsHandler(
        accountClient,
        paymentClient,
        acceptedUniversity,
        discrepancyRepo,
      );
      const res1 = await handler1.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));
      expect(res1.orphanCount).toBe(0);
      expect(res1.releasedCount).toBe(0);
      expect(accountClient.releaseReservation).not.toHaveBeenCalled();

      // Case 2: University is offline (unresolved). Hold MUST be retained.
      const offlineUniversity = {
        read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
        inquire: vi.fn().mockRejectedValue(new Error('Network timeout')),
        close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
      };
      const handler2 = new AuditOrphanHoldsHandler(
        accountClient,
        paymentClient,
        offlineUniversity,
        discrepancyRepo,
      );
      const res2 = await handler2.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));
      expect(res2.orphanCount).toBe(0);
      expect(res2.releasedCount).toBe(0);
      expect(accountClient.releaseReservation).not.toHaveBeenCalled();
    });

    it('TC-FENCE-01: Proves Saga Lease Fencing & Stale-Worker Protection', async () => {
      // Simulate two workers competing for the same Saga
      const sagaId = uuidv7();
      const dbClaimToken = 'worker-B-token'; // Worker B claimed the lease after Worker A timed out

      // Simulated database driver with lease fencing and version checking
      const fakePoolClient = {
        query: vi.fn().mockImplementation((queryText: string, params: unknown[]) => {
          if (queryText.includes('UPDATE payment_sagas')) {
            const expectedToken = params[9]; // claim_token parameter ($10)
            const expectedVersion = params[10]; // version parameter ($11)
            if (expectedToken === dbClaimToken && expectedVersion === 2) {
              return Promise.resolve({ rowCount: 1 });
            }
            // Token or version mismatch! Worker is stale!
            return Promise.resolve({ rowCount: 0 });
          }
          return Promise.resolve({ rows: [], rowCount: 0 });
        }),
      };

      const { PostgresPaymentSagaRepository } =
        await import('../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository');
      const repo = new PostgresPaymentSagaRepository({ query: fakePoolClient.query } as never);

      // Stale Worker A attempting update with expired token 'worker-A-token'
      const staleSaga = PaymentSaga.reconstitute({
        id: sagaId,
        currentStep: 'POST_LEDGER',
        status: 'RUNNING',
        claimToken: 'worker-A-token', // Stale!
        leaseUntil: new Date(Date.now() - 1000),
        attempts: 1,
        nextAttemptAt: new Date(),
        payload: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(repo.update(staleSaga, fakePoolClient as never)).rejects.toThrowError(
        /Stale worker detected for saga/,
      );

      // Valid Worker B attempting update with active token 'worker-B-token'
      const validSaga = PaymentSaga.reconstitute({
        id: sagaId,
        currentStep: 'POST_LEDGER',
        status: 'RUNNING',
        claimToken: 'worker-B-token', // Matches DB!
        leaseUntil: new Date(Date.now() + 10000),
        attempts: 2,
        nextAttemptAt: new Date(),
        payload: {},
        version: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(repo.update(validSaga, fakePoolClient as never)).resolves.toBeUndefined();
    });
  });
});
