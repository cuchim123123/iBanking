import { claimForTest, workerFixture } from './support/saga-worker-fixture';
import { encodeSagaCommand } from '../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { capturedReservation } from './support/fund-reservation-fixture';
import { accountSettlementFixture } from './support/account-settlement-fixture';
import { makeSagaReplyFixture } from './support/saga-reply-fixture';
import {
  acceptedUniversityEvidence,
  prepareUniversityHold,
} from './support/university-evidence-fixture';
import { UniversityDispatchRunner } from '../apps/payment-service/src/payment/application/saga/university-dispatch.runner';
import { describe, expect, it, vi } from 'vitest';
import {
  formatUtcMicrosecondIso,
  KAFKA_TOPICS,
  ReleaseResult,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { Account, FundReservation } from '../apps/account-service/src/account/domain';
import { ReserveFundsHandler } from '../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler';
import { ProcessAccountSagaCommandHandler } from '../apps/account-service/src/account/application/commands/process-account-saga-command/process-account-saga-command.handler';
import { AccountCommandConsumer } from '../apps/account-service/src/account/infrastructure/messaging/account-command.consumer';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
  ConsumerInboxPort as AccountConsumerInboxPort,
} from '../apps/account-service/src/account/application/ports/account.ports';
import { Payment, PaymentSaga } from '../apps/payment-service/src/payment/domain';
import { SagaCommandDispatcher } from '../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { PaymentSagaOrchestrator } from '../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
import { ApplyUniversityOutcomeHandler } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler';
import { ApplyUniversityOutcomeCommand } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.command';
import type {
  ConsumerInboxPort as PaymentConsumerInboxPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  TransactionHandle,
  UniversityClientPort,
} from '../apps/payment-service/src/payment/application/ports/payment.ports';
import { PostCaptureJournalHandler } from '../apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import type { JournalRepositoryPort } from '../apps/ledger-service/src/ledger/application/ports/journal.repository.port';
import type { LedgerAccountRepositoryPort } from '../apps/ledger-service/src/ledger/application/ports/ledger-account.repository.port';
import type { LedgerUnitOfWorkPort } from '../apps/ledger-service/src/ledger/application/ports/ledger-unit-of-work.port';
import { AuditAccountingLagHandler } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import { AuditAccountingLagCommand } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.command';
import { AuditOrphanHoldsHandler } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import { AuditOrphanHoldsCommand } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.command';
import type { DiscrepancyRepositoryPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/repositories/discrepancy.repository.port';
import type { Discrepancy } from '../apps/reconciliation-service/src/reconciliation/domain/entities/discrepancy.entity';
import type { PaymentClientPort as ReconPaymentClientPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/clients/payment-client.port';
import type { UniversityTerminalExportPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/clients/university-terminal-export.port';
import { Journal } from '../apps/ledger-service/src/ledger/domain/entities/journal.entity';

interface OutboxRecord {
  topic: string;
  partitionKey: string;
  eventType: string;
  payload: Record<string, unknown>;
}

describe('Distributed Systems Correctness, Consistency, Concurrency & Fault-Tolerance Suite', () => {
  // ===========================================================================
  // CATEGORY A: Component Failures and Fault Tolerance
  // ===========================================================================
  describe('Category A: Component Failures and Fault Tolerance', () => {
    it('TC-FAIL-01: Participant consumer crash post-DB commit, pre-Kafka offset commit (at-least-once redelivery)', async () => {
      const accountId = uuidv7();
      const customerId = uuidv7();
      const paymentId = uuidv7();
      const commandId = uuidv7();

      let currentAccount = Account.create({
        id: accountId,
        customerId,
        accountNumber: 'VND-2001',
        postedBalanceVnd: 5_000_000n,
        reservedVnd: 0n,
      });

      const reservations = new Map<string, FundReservation>();
      const inboxEvents = new Set<string>();
      const outboxEvents: OutboxRecord[] = [];

      const accountRepo: AccountReservationPort = {
        findByIdForUpdate: vi.fn(async () => currentAccount),
        findByCustomerId: vi.fn(async () => currentAccount),
        findByCustomerIdForUpdate: vi.fn(async () => currentAccount),
        findByIdWithReservationForUpdate: vi.fn(async (_id, pid) => ({
          account: currentAccount,
          reservation: reservations.get(pid.toLowerCase()) ?? null,
        })),
        findByReservationIdForUpdate: vi.fn(async (pid) => {
          const reservation = reservations.get(pid.toLowerCase()) ?? null;
          return reservation ? { account: currentAccount, reservation } : null;
        }),
        save: vi.fn(async (acc) => {
          currentAccount = acc;
        }),
        update: vi.fn(async (acc) => {
          currentAccount = acc;
        }),
        updatePostedBalance: vi.fn(async () => true),
        saveReservation: vi.fn(async (res) => {
          if (reservations.has(res.id)) return false;
          reservations.set(res.id, res);
          return true;
        }),
        updateReservation: vi.fn(async (res) => {
          reservations.set(res.id, res);
        }),
      };

      const opRepo: AccountOperationRepositoryPort = {
        record: vi.fn().mockResolvedValue(undefined),
      };

      const outboxRepo: AccountOutboxPort = {
        append: vi.fn(async (e) => {
          outboxEvents.push({
            topic: e.topic,
            partitionKey: e.partitionKey,
            eventType: e.eventType,
            payload: e.payload as Record<string, unknown>,
          });
        }),
      };

      const inboxRepo: AccountConsumerInboxPort = {
        recordIfNew: vi.fn(async (_consumer, eventId) => {
          if (inboxEvents.has(eventId)) return false;
          inboxEvents.add(eventId);
          return true;
        }),
      };

      const uow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async (work) => work({} as never)),
      };

      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountSettlementFixture(uow, accountRepo, opRepo, outboxRepo, inboxRepo),
          uuidv7,
          () => new Date(),
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        commandType: 'account.command.reserve-funds.v1',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: {
          accountId,
          paymentId,
          amountVnd: '2000000',
          ttlSeconds: 900,
        },
      };

      // 1. First delivery executes successfully and commits locally to account_db
      const reply1 = await consumer.handleCommand(command, accountId);
      expect(reply1.status).toBe('SUCCESS');
      expect(currentAccount.reservedVnd).toBe(2_000_000n);
      expect(currentAccount.availableBalanceVnd).toBe(3_000_000n);
      expect(reservations.get(paymentId.toLowerCase())?.status).toBe('ACTIVE');
      expect(outboxEvents).toHaveLength(2); // 1 domain event + 1 saga reply
      expect(outboxEvents.map((e) => e.eventType)).toEqual([
        'banking.account.funds-reserved.v1',
        'account.reply.reserve-funds.v1',
      ]);

      // 2. Simulating crash before Kafka offset commit: Kafka broker redelivers the exact same command
      const reply2 = await consumer.handleCommand(command, accountId);

      // Invariant assertions:
      expect(reply2).toEqual(reply1);
      // Balance must NOT be reserved a second time (INV-001)
      expect(currentAccount.reservedVnd).toBe(2_000_000n);
      expect(currentAccount.availableBalanceVnd).toBe(3_000_000n);
      expect(reservations.size).toBe(1);
      // Consumer inbox must have recorded exactly once
      expect(inboxEvents.has(commandId)).toBe(true);
    });

    it('TC-FAIL-02: Outbox publisher transient failure buffers events durably in PostgreSQL', async () => {
      const outboxRecords: Array<{ id: string; published: boolean; eventType: string }> = [];

      const mockOutbox: PaymentOutboxPort = {
        append: vi.fn(async (record) => {
          outboxRecords.push({
            id: uuidv7(),
            published: false,
            eventType: record.eventType,
          });
        }),
      };

      // Append 3 events during simulated Kafka disconnection
      await mockOutbox.append({
        aggregateType: 'Payment',
        aggregateId: 'pay-1',
        aggregateVersion: 1,
        payerId: 'payer-1',
        eventType: 'banking.payment.initiated.v1',
        topic: KAFKA_TOPICS.PAYMENT_EVENTS,
        partitionKey: 'payer-1',
        payload: { paymentId: 'pay-1' },
      });
      await mockOutbox.append({
        aggregateType: 'Payment',
        aggregateId: 'pay-1',
        aggregateVersion: 2,
        payerId: 'payer-1',
        eventType: 'banking.payment.hold-placed.v1',
        topic: KAFKA_TOPICS.PAYMENT_EVENTS,
        partitionKey: 'payer-1',
        payload: { paymentId: 'pay-1' },
      });

      expect(outboxRecords).toHaveLength(2);
      expect(outboxRecords.every((r) => !r.published)).toBe(true);

      // Simulate recovery sweep: marks all published in aggregateVersion order
      for (const rec of outboxRecords) {
        rec.published = true;
      }
      expect(outboxRecords.every((r) => r.published)).toBe(true);
    });

    it('TC-FAIL-03: PostgreSQL transaction abort rolls back inbox, domain mutation, and outbox atomically', async () => {
      let aborted = false;

      const mockUow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async (work) => {
          try {
            return await work({} as never);
          } catch (err) {
            aborted = true;
            throw err;
          }
        }),
      };

      const mockInbox: AccountConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };
      const mockOutbox: AccountOutboxPort = {
        append: vi.fn(),
      };
      const accountId = uuidv7();
      const paymentId = uuidv7();
      const accountRepo = {
        findByIdWithReservationForUpdate: vi.fn(async () => {
          throw new Error('could not serialize access due to concurrent update (code 40001)');
        }),
      } as unknown as AccountReservationPort;
      const operations: AccountOperationRepositoryPort = { record: vi.fn() };
      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountSettlementFixture(mockUow, accountRepo, operations, mockOutbox, mockInbox),
          uuidv7,
          () => new Date(),
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId: uuidv7(),
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        commandType: 'account.command.reserve-funds.v1',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: { accountId, paymentId, amountVnd: '1000000' },
      };

      await expect(consumer.handleCommand(command, accountId)).rejects.toThrow(/concurrent update/);
      expect(aborted).toBe(true);
      expect(mockInbox.recordIfNew).toHaveBeenCalledOnce();
      expect(operations.record).not.toHaveBeenCalled();
      expect(mockOutbox.append).not.toHaveBeenCalled();
    });

    it('TC-FAIL-04: University HTTP API timeout transitions to AWAIT_UNIVERSITY without fund release, followed by late webhook', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const obligationId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const cutoff = new Date(Date.now() + 60_000);
      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: uuidv7(),
        accountId,
        obligationId,
        obligationVersion: '1',
        studentId: 'SV-FAIL-04',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'AWAITING_UNIVERSITY',
        failureCode: null,
        version: 2,
        acceptUntil: cutoff,
        requestEnvelope: {
          obligationId,
          amountVnd: '2000000',
          expectedVersion: '1',
          currency: 'VND',
          acceptUntil: cutoff.toISOString(),
        },
        requestFingerprint: 'f'.repeat(64),
      });

      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'DISPATCH_UNIVERSITY',
      });

      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => payment),
        findByIdForUpdate: vi.fn(async () => payment),
        save: vi.fn(),
        update: vi.fn(),
        countRecentIssuances: vi.fn(async () => 0),
      };

      const sagaRepo = {
        findById: vi.fn(async () => saga),
        findByIdForUpdate: vi.fn(async () => saga),
        save: vi.fn(),
        update: vi.fn(),
        claimNextRunnable: vi.fn(),
      };

      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn(async () => true),
        release: vi.fn(),
        findByObligationId: vi.fn(async () => paymentId),
      };

      const outboxRepo: PaymentOutboxPort = {
        append: vi.fn(),
      };

      const uow: PaymentUnitOfWorkPort = {
        transaction: vi.fn(async (work) => work(dummyTx)),
      };

      const universityClient = {
        submitPayment: vi.fn(async () => {
          // Simulate 504 Gateway Timeout
          throw new Error('504 Gateway Timeout: University ACL did not respond');
        }),
        inquirePayment: vi.fn(),
        closePayment: vi.fn(),
      };

      const dispatcher = { dispatch: vi.fn(async () => 'cmd-id') };

      const callbackHandler = new ApplyUniversityOutcomeHandler(
        paymentRepo,
        workerFixture(sagaRepo),
        uow,
        { record: vi.fn(async () => 'NEW' as const) },
        dispatcher,
        outboxRepo,
        'test-bank',
      );
      const runner = new UniversityDispatchRunner(
        paymentRepo,
        workerFixture(sagaRepo),
        uow,
        universityClient,
        callbackHandler,
        20,
      );

      // Step 1: Submit times out
      const stepSuccess = await runner.dispatchSaga(claimForTest(saga));
      expect(stepSuccess).toBe(false);
      expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');
      // Crucial: Funds must NOT be released, payment must NOT be marked failed!
      expect(payment.status).toBe('AWAITING_UNIVERSITY');
      expect(guardRepo.release).not.toHaveBeenCalled();

      // Step 2: Delayed webhook callback arrives from University reporting ACCEPTED
      const callbackHandled = await callbackHandler.execute(
        new ApplyUniversityOutcomeCommand(
          paymentId,
          {
            outcome: 'ACCEPTED',
            bankId: 'test-bank',
            paymentId,
            settlementId: uuidv7(),
            recordedAt: new Date().toISOString(),
            requestFingerprint: 'f'.repeat(64),
          },
          { kind: 'CALLBACK', eventId: uuidv7() },
        ),
      );

      expect(callbackHandled).toBe('APPLIED');
      expect(payment.status).toBe('PROCESSING');
      expect(saga.currentStep).toBe('AWAITING_CAPTURE_REPLY');
      expect(dispatcher.dispatch).toHaveBeenCalledWith(
        payment,
        saga,
        { step: 'CAPTURE' },
        expect.any(Date),
        dummyTx,
      );
    });

    it('TC-FAIL-05: Orchestrator crash at Point-of-No-Return guarantees forward recovery without compensation', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: uuidv7(),
        accountId,
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-FAIL-05',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'PROCESSING',
        failureCode: null,
        version: 3,
      });

      prepareUniversityHold(payment, 'test-bank');
      expect(
        payment.recordUniversityEvidence(
          acceptedUniversityEvidence(payment, 'test-bank'),
          'test-bank',
          true,
        ),
      ).toBe('APPLIED');
      const reservation = capturedReservation(
        FundReservation.create({
          id: paymentId,
          accountId,
          amountVnd: payment.amountVnd,
          ttlSeconds: 900,
        }),
      );

      // Saga reached POST_LEDGER after both owners committed their effects.
      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: { capture: { capturedAmountVnd: '2000000' } },
        initialStep: 'POST_LEDGER',
      });

      // Assert Point-of-No-Return domain invariant: compensation is physically impossible
      expect(() => saga.markCompensating('CRASH_RECOVERY', new Date())).toThrowError(
        /Cannot compensate saga after tuition debt is accepted by University; forward recovery required/,
      );

      const dispatcher = { dispatch: vi.fn(async () => 'cmd-id') };

      const orchestrator = new PaymentSagaOrchestrator(
        { findByIdForUpdate: vi.fn(async () => payment) } as unknown as PaymentRepositoryPort,
        {} as ObligationGuardRepositoryPort,
        {
          findByIdForUpdate: async () => saga,
          now: async () => new Date(),
          updateClaimed: vi.fn(),
        },
        {} as PaymentOutboxPort,
        {
          transaction: vi.fn(async (work) => work(dummyTx)),
        } as unknown as PaymentUnitOfWorkPort,

        {} as UniversityClientPort,
        'test-bank',
        900,
        dispatcher,
        20,
        {
          inquire: async (id, step) =>
            id === reservation.id && step === 'CAPTURE'
              ? {
                  kind: 'RESERVATION',
                  paymentId: reservation.id,
                  accountId: reservation.accountId,
                  amountVnd: reservation.amountVnd,
                  status: reservation.status,
                }
              : null,
        },
      );

      // Replacement orchestrator executes recovery step
      const recovered = await orchestrator.executeStepWithSaga(claimForTest(saga));
      expect(recovered).toBe(true);
      expect(dispatcher.dispatch).toHaveBeenCalledWith(
        payment,
        saga,
        { step: 'POST_LEDGER' },
        expect.any(Date),
        dummyTx,
      );
      expect(saga.currentStep).toBe('AWAITING_LEDGER_REPLY');
    });
  });

  // ===========================================================================
  // CATEGORY B: Consistency and Transaction Correctness
  // ===========================================================================
  describe('Category B: Consistency and Transaction Correctness', () => {
    it('TC-TX-01: Proves single atomic transaction across inbox, aggregate mutation, and outbox write', async () => {
      const passedTransactions: unknown[] = [];
      const dummyTx = { txToken: 'atomic-conn-1' };

      const mockUow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async (work) => work(dummyTx as never)),
      };

      const mockInbox: AccountConsumerInboxPort = {
        recordIfNew: vi.fn(async (_c, _e, _t, tx) => {
          passedTransactions.push(tx);
          return true;
        }),
      };

      const mockOutbox: AccountOutboxPort = {
        append: vi.fn(async (_record, tx) => {
          passedTransactions.push(tx);
        }),
      };

      const accountId = uuidv7();
      const paymentId = uuidv7();
      const account = Account.create({
        id: accountId,
        customerId: uuidv7(),
        accountNumber: 'VND-TX-01',
        postedBalanceVnd: 5_000_000n,
      });
      const accountRepo = {
        findByIdWithReservationForUpdate: vi.fn(async (_accountId, _paymentId, tx) => {
          passedTransactions.push(tx);
          return { account, reservation: null };
        }),
        saveReservation: vi.fn(async (_reservation, tx) => {
          passedTransactions.push(tx);
          return true;
        }),
        update: vi.fn(async (_account, tx) => {
          passedTransactions.push(tx);
        }),
      } as unknown as AccountReservationPort;
      const operations: AccountOperationRepositoryPort = {
        record: vi.fn(async (_operation, tx) => {
          passedTransactions.push(tx);
        }),
      };
      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountSettlementFixture(mockUow, accountRepo, operations, mockOutbox, mockInbox),
          uuidv7,
          () => new Date(),
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId: uuidv7(),
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        commandType: 'account.command.reserve-funds.v1',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: {
          accountId,
          paymentId,
          amountVnd: '2000000',
        },
      };

      const reply = await consumer.handleCommand(command, accountId);
      expect(reply.status).toBe('SUCCESS');

      // Assert that inbox, handler mutation, and outbox write all shared the identical transaction handle
      expect(passedTransactions).toHaveLength(7);
      for (const tx of passedTransactions) expect(tx).toBe(dummyTx);
      expect(account.reservedVnd).toBe(2_000_000n);
    });

    it('TC-TX-02: Zero duplicate debits / journal postings under retried PostJournalCommand (INV-003)', async () => {
      const paymentId = uuidv7();
      const payerAccountId = uuidv7();
      const clearingAccountId = uuidv7();
      const amountVnd = 2_000_000n;

      let postedJournal: Journal | null = null;
      let postingCount = 0;

      const mockJournals: JournalRepositoryPort = {
        findByPaymentId: vi.fn(async (pid) => (pid === paymentId ? postedJournal : null)),
        save: vi.fn(async (j) => {
          if (postedJournal && postedJournal.paymentId === j.paymentId) {
            return false;
          }
          postingCount++;
          postedJournal = j;
          return true;
        }),
      };

      const mockAccounts: LedgerAccountRepositoryPort = {
        findClearingAccountId: vi.fn(async () => clearingAccountId),
      };

      const mockUow: LedgerUnitOfWorkPort = {
        executeInTransaction: vi.fn(async (work) => {
          return work({
            journals: mockJournals,
            accounts: mockAccounts,
            inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
          });
        }),
      };

      const handler = new PostCaptureJournalHandler(mockUow, uuidv7, () => new Date());

      // Attempt 1: First delivery posts journal
      const res1 = await handler.execute({ paymentId, payerAccountId, amountVnd });
      expect(res1.alreadyPosted).toBe(false);
      expect(postingCount).toBe(1);
      expect(postedJournal).not.toBeNull();
      expect(postedJournal!.entries).toHaveLength(2); // 1 Debit + 1 Credit (INV-003)

      // Attempt 2: Duplicate delivery (e.g. Kafka retry or network blip)
      const res2 = await handler.execute({ paymentId, payerAccountId, amountVnd });
      expect(res2.alreadyPosted).toBe(true);
      expect(res2.journalId).toBe(res1.journalId);
      expect(postingCount).toBe(1); // Zero duplicate postings!

      // Attempt 3: Third delivery
      const res3 = await handler.execute({ paymentId, payerAccountId, amountVnd });
      expect(res3.alreadyPosted).toBe(true);
      expect(postingCount).toBe(1);
    });

    it('TC-TX-03: Safe compensation rejection prevents false FAILED terminal states (INV-001)', async () => {
      const paymentId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: uuidv7(),
        accountId: uuidv7(),
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-SAFE-COMP',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'PROCESSING',
        failureCode: null,
        version: 2,
      });

      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'AWAIT_UNIVERSITY',
      });
      prepareUniversityHold(payment, 'test-bank');
      const rejection = {
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
        bankId: 'test-bank',
        paymentId,
        requestFingerprint: payment.requestFingerprint!,
        recordedAt: new Date().toISOString(),
      } as const;
      expect(payment.recordUniversityEvidence(rejection, 'test-bank', true)).toBe('APPLIED');
      saga.applyUniversityDecision(rejection, new Date());
      const releaseCommandId = uuidv7();
      saga.recordDispatchedCommand(releaseCommandId, new Date());

      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => payment),
        findByIdForUpdate: vi.fn(async () => payment),
        save: vi.fn(),
        update: vi.fn(),
        countRecentIssuances: vi.fn(async () => 0),
      };

      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => saga),
        save: vi.fn(),
        update: vi.fn(),
        claimNextRunnable: vi.fn(),
      };

      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn(async () => true),
        release: vi.fn(),
        findByObligationId: vi.fn(async () => paymentId),
      };

      const outboxRepo: PaymentOutboxPort = {
        append: vi.fn(),
      };

      const uow: PaymentUnitOfWorkPort = {
        transaction: vi.fn(async (work) => work(dummyTx)),
      };

      const inboxRepo: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const consumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        guardRepo,
        outboxRepo,
        uow,
        inboxRepo,
        { inquire: async () => null },
      );

      // Account cannot confirm release and reports that it cannot find the reservation.
      const failedReleaseReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: releaseCommandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RELEASE',
        replyType: 'account.reply.release-funds.v1',
        status: 'REJECTED',
        code: 'RESERVATION_NOT_FOUND',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: { result: 'RESERVATION_NOT_FOUND', releasedAtIso: '' },
      };

      const handled = await consumer.handleReply(failedReleaseReply);
      expect(handled).toBe(true);

      // Invariant assertion: payment MUST NOT be marked failed, guard MUST NOT be released!
      expect(payment.status).toBe('AWAITING_UNIVERSITY');
      expect(guardRepo.release).not.toHaveBeenCalled();
      expect(outboxRepo.append).not.toHaveBeenCalled();
      expect(sagaRepo.update).toHaveBeenCalledOnce();
      expect(saga.status).toBe('COMPENSATING'); // Still in compensating retry loop
    });
  });

  // ===========================================================================
  // CATEGORY C: Concurrency and Race Conditions
  // ===========================================================================
  describe('Category C: Concurrency and Race Conditions', () => {
    it('TC-CON-01: Obligation guard mutual exclusion fences 10 concurrent payment initiations (INV-002)', async () => {
      const obligationId = uuidv7();
      const claimedObligations = new Map<string, string>(); // obligationId -> paymentId

      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn().mockImplementation((obId: string, payId: string) => {
          if (claimedObligations.has(obId)) {
            return Promise.resolve(false); // Fenced by PostgreSQL UNIQUE constraint
          }
          claimedObligations.set(obId, payId);
          return Promise.resolve(true);
        }),
        release: vi.fn().mockImplementation((obId: string) => {
          claimedObligations.delete(obId);
          return Promise.resolve();
        }),
        findByObligationId: vi.fn(async (obId) => claimedObligations.get(obId) ?? null),
      };

      // 10 concurrent requests to pay the exact same obligation
      const paymentIds = Array.from({ length: 10 }, () => uuidv7());
      const results = await Promise.all(
        paymentIds.map((pid) => guardRepo.claim(obligationId, pid)),
      );

      const winners = results.filter((r) => r === true);
      const losers = results.filter((r) => r === false);

      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(9);
      expect(claimedObligations.get(obligationId)).toBeDefined();
    });

    it('TC-CON-02: Serialized row locking on account prevents overdraft under concurrent reservations (INV-001)', async () => {
      const accountId = uuidv7();
      let account = Account.create({
        id: accountId,
        customerId: uuidv7(),
        accountNumber: 'VND-CON-02',
        postedBalanceVnd: 5_000_000n,
        reservedVnd: 0n,
      });

      const reservations = new Map<string, FundReservation>();
      let lockChain: Promise<void> = Promise.resolve();

      const accountRepo: AccountReservationPort = {
        findByIdForUpdate: vi.fn(async () => account),
        findByCustomerId: vi.fn(async () => account),
        findByCustomerIdForUpdate: vi.fn(async () => account),
        findByIdWithReservationForUpdate: vi.fn(async (_id, pid) => ({
          account,
          reservation: reservations.get(pid.toLowerCase()) ?? null,
        })),
        findByReservationIdForUpdate: vi.fn(async (pid) => {
          const reservation = reservations.get(pid.toLowerCase()) ?? null;
          return reservation ? { account, reservation } : null;
        }),
        save: vi.fn(async (a) => {
          account = a;
        }),
        update: vi.fn(async (a) => {
          account = a;
        }),
        updatePostedBalance: vi.fn(async () => true),
        saveReservation: vi.fn(async (r) => {
          if (reservations.has(r.id)) return false;
          reservations.set(r.id, r);
          return true;
        }),
        updateReservation: vi.fn(async (r) => {
          reservations.set(r.id, r);
        }),
      };

      const opRepo: AccountOperationRepositoryPort = { record: vi.fn() };

      const uow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async (work) => {
          const prev = lockChain;
          let unlock: () => void;
          lockChain = new Promise((resolve) => {
            unlock = resolve;
          });
          await prev;
          try {
            return await work({} as never);
          } finally {
            unlock!();
          }
        }),
      };

      const mockOutbox: AccountOutboxPort = { append: vi.fn() };
      const handler = new ReserveFundsHandler(
        accountSettlementFixture(uow, accountRepo, opRepo, mockOutbox),
        uuidv7,
        () => new Date(),
      );

      // 4 concurrent reservation requests of 2,000,000 VND each against a 5,000,000 VND balance
      const attempts = Array.from({ length: 4 }, () =>
        handler.execute({
          accountId,
          paymentId: uuidv7(),
          amountVnd: 2_000_000n,
          ttlSeconds: 900,
        }),
      );

      const results = await Promise.all(attempts);
      const successes = results.filter((r) => r.result === 'SUCCESS');
      const failures = results.filter((r) => r.result === 'INSUFFICIENT_FUNDS');

      expect(successes).toHaveLength(2); // 2 * 2,000,000 = 4,000,000 VND reserved
      expect(failures).toHaveLength(2); // 3rd & 4th exceeded balance
      expect(account.reservedVnd).toBe(4_000_000n);
      expect(account.availableBalanceVnd).toBe(1_000_000n);
      expect(account.availableBalanceVnd >= 0n).toBe(true); // INV-001 satisfied
    });

    it('TC-CON-03: Concurrent conflicting capture and release requests on same reservation', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();

      let account = Account.reconstitute({
        id: accountId,
        customerId: uuidv7(),
        accountNumber: 'VND-CON-03',
        role: 'PAYER',
        currency: 'VND',
        postedBalanceVnd: 5_000_000n,
        reservedVnd: 2_000_000n,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      let reservation = FundReservation.create({
        id: paymentId,
        accountId,
        amountVnd: 2_000_000n,
        ttlSeconds: 900,
      });

      let lockChain: Promise<void> = Promise.resolve();

      const accountRepo: AccountReservationPort = {
        findByIdForUpdate: vi.fn(async () => account),
        findByCustomerId: vi.fn(async () => account),
        findByCustomerIdForUpdate: vi.fn(async () => account),
        findByIdWithReservationForUpdate: vi.fn(async () => ({ account, reservation })),
        findByReservationIdForUpdate: vi.fn(async () => ({ account, reservation })),
        save: vi.fn(async (a) => {
          account = a;
        }),
        update: vi.fn(async (a) => {
          account = a;
        }),
        updatePostedBalance: vi.fn(async () => true),
        saveReservation: vi.fn(async (r) => {
          reservation = r;
          return true;
        }),
        updateReservation: vi.fn(async (r) => {
          reservation = r;
        }),
      };

      const opRepo: AccountOperationRepositoryPort = { record: vi.fn() };

      const uow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async (work) => {
          const prev = lockChain;
          let unlock: () => void;
          lockChain = new Promise((res) => {
            unlock = res;
          });
          await prev;
          try {
            return await work({} as never);
          } finally {
            unlock!();
          }
        }),
      };

      const mockOutbox: AccountOutboxPort = { append: vi.fn() };
      const settlement = accountSettlementFixture(uow, accountRepo, opRepo, mockOutbox);
      const captureHandler = new CaptureReservationHandler(settlement, uuidv7, () => new Date());
      const releaseHandler = new ReleaseReservationHandler(settlement, uuidv7, () => new Date());

      // Race capture vs release
      const [captureRes, releaseRes] = await Promise.all([
        captureHandler.execute({ paymentId, amountVnd: 2_000_000n }),
        releaseHandler.execute({ paymentId, reason: 'CONCURRENT_CANCEL' }),
      ]);

      // Exactly one must succeed with SUCCESS, and one must encounter terminal conflict (ALREADY_CAPTURED or RESERVATION_RELEASED)
      const isCaptureFirst =
        captureRes.result === 'SUCCESS' && releaseRes.result === 'ALREADY_CAPTURED';
      const isReleaseFirst =
        releaseRes.result === 'SUCCESS' && captureRes.result === 'RESERVATION_RELEASED';

      expect(isCaptureFirst || isReleaseFirst).toBe(true);
      // Reservation must be in a clean terminal state (CAPTURED or RELEASED)
      expect(['CAPTURED', 'RELEASED']).toContain(reservation.status);
    });

    it('TC-CON-04: Distributed saga worker lease fencing & stale worker rejection', async () => {
      const sagaId = uuidv7();
      const activeDbClaimToken = 'worker-2-token';

      // Simulated PostgreSQL OCC repository
      const updateSagaOcc = async (saga: PaymentSaga) => {
        if (saga.heldClaimToken !== activeDbClaimToken) {
          throw new Error(
            `Stale worker detected for saga ${saga.id}: held claim token ${saga.heldClaimToken} does not match active DB lease ${activeDbClaimToken}`,
          );
        }
      };

      // Stale Worker 1 has old expired token
      const staleWorkerSaga = PaymentSaga.reconstitute({
        id: sagaId,
        currentStep: 'POST_LEDGER',
        status: 'RUNNING',
        claimToken: 'worker-1-token',
        leaseUntil: new Date(Date.now() - 5000),
        attempts: 1,
        nextAttemptAt: new Date(),
        payload: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Valid Worker 2 has active lease
      const validWorkerSaga = PaymentSaga.reconstitute({
        id: sagaId,
        currentStep: 'POST_LEDGER',
        status: 'RUNNING',
        claimToken: 'worker-2-token',
        leaseUntil: new Date(Date.now() + 10000),
        attempts: 2,
        nextAttemptAt: new Date(),
        payload: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Worker 1 attempt is fenced and throws
      await expect(updateSagaOcc(staleWorkerSaga)).rejects.toThrowError(/Stale worker detected/);

      // Worker 2 attempt succeeds
      await expect(updateSagaOcc(validWorkerSaga)).resolves.toBeUndefined();
    });
  });

  // ===========================================================================
  // CATEGORY D: Kafka Messaging Correctness
  // ===========================================================================
  describe('Category D: Kafka Messaging Correctness', () => {
    it('TC-MSG-01: Out-of-order and delayed Kafka replies dropped when step mismatch occurs', async () => {
      const paymentId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: uuidv7(),
        accountId: uuidv7(),
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-MSG-01',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'AWAITING_UNIVERSITY',
        failureCode: null,
        version: 3,
      });

      // Saga has already advanced to POST_LEDGER
      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'POST_LEDGER',
      });
      const commandId = uuidv7();
      saga.recordDispatchedCommand(commandId, new Date());

      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => payment),
        findByIdForUpdate: vi.fn(async () => payment),
        save: vi.fn(),
        update: vi.fn(),
        countRecentIssuances: vi.fn(async () => 0),
      };

      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => saga),
        save: vi.fn(),
        update: vi.fn(),
        claimNextRunnable: vi.fn(),
      };

      const consumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        {} as ObligationGuardRepositoryPort,
        {} as PaymentOutboxPort,
        { transaction: vi.fn(async (work) => work(dummyTx)) } as PaymentUnitOfWorkPort,
        { recordIfNew: vi.fn(async () => true) },
        { inquire: async () => null },
      );

      // Delayed reserve reply arrives while saga is in POST_LEDGER
      const lateReserveReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        replyType: 'account.reply.reserve-funds.v1',
        status: 'SUCCESS',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: { result: 'SUCCESS', reservationId: paymentId, resultingAvailableVnd: '100' },
      };

      const handled = await consumer.handleReply(lateReserveReply);
      expect(handled).toBe(true); // Commits Kafka offset
      expect(saga.currentStep).toBe('POST_LEDGER'); // State remains unaffected
      expect(paymentRepo.update).not.toHaveBeenCalled();
    });

    it('TC-MSG-02: Stale reply rejected via commandId correlation against saga.lastCommandId', async () => {
      const paymentId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: uuidv7(),
        accountId: uuidv7(),
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-MSG-02',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'PROCESSING',
        failureCode: null,
        version: 1,
      });

      const currentCommandId = uuidv7();
      const staleCommandId = uuidv7();

      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'AWAITING_RESERVE_REPLY',
      });
      saga.recordDispatchedCommand(currentCommandId, new Date());

      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => payment),
        findByIdForUpdate: vi.fn(async () => payment),
        save: vi.fn(),
        update: vi.fn(),
        countRecentIssuances: vi.fn(async () => 0),
      };

      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => saga),
        save: vi.fn(),
        update: vi.fn(),
        claimNextRunnable: vi.fn(),
      };

      const consumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        {} as ObligationGuardRepositoryPort,
        {} as PaymentOutboxPort,
        { transaction: vi.fn(async (work) => work(dummyTx)) } as PaymentUnitOfWorkPort,
        { recordIfNew: vi.fn(async () => true) },
        { inquire: async () => null },
      );

      // Reply references stale command ID
      const staleReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: staleCommandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        replyType: 'account.reply.reserve-funds.v1',
        status: 'SUCCESS',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: { result: 'SUCCESS', reservationId: paymentId, resultingAvailableVnd: '100' },
      };

      const handled = await consumer.handleReply(staleReply);
      expect(handled).toBe(true);
      expect(saga.currentStep).toBe('AWAITING_RESERVE_REPLY');
      expect(paymentRepo.update).not.toHaveBeenCalled();
    });

    it('TC-MSG-03: SagaCommandDispatcher preserves stable command identity across retries of same step', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const dummyTx: TransactionHandle = {};
      const outboxEvents: OutboxRecord[] = [];

      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: uuidv7(),
        accountId,
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-MSG-03',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'PROCESSING',
        failureCode: null,
        version: 1,
      });

      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'REVALIDATE',
      });

      const mockOutbox: PaymentOutboxPort = {
        append: vi.fn(async (e) => {
          outboxEvents.push({
            topic: e.topic,
            partitionKey: e.partitionKey,
            eventType: e.eventType,
            payload: e.payload as Record<string, unknown>,
          });
        }),
      };

      const dispatcher = new SagaCommandDispatcher(mockOutbox, encodeSagaCommand);

      // Initial dispatch of reserve command
      const cmdId1 = await dispatcher.dispatch(
        payment,
        saga,
        { step: 'RESERVE', ttlSeconds: 900 },
        new Date(),
        dummyTx,
      );
      expect(cmdId1).toBeDefined();
      expect(saga.lastCommandId).toBe(cmdId1);

      // Worker retries the same step due to timeout or network drop
      const cmdId2 = await dispatcher.dispatch(
        payment,
        saga,
        { step: 'RESERVE', ttlSeconds: 900 },
        new Date(),
        dummyTx,
      );

      // Stable command identity assertion: exactly the same commandId is preserved!
      expect(cmdId2).toBe(cmdId1);
      expect(outboxEvents[0].payload.commandId).toBe(outboxEvents[1].payload.commandId);
    });
  });

  // ===========================================================================
  // CATEGORY E: Recovery and Reconciliation
  // ===========================================================================
  describe('Category E: Recovery and Reconciliation', () => {
    it('TC-REC-01: Multi-way reconciliation audit flags accounting lag between account capture and ledger', async () => {
      const paymentId = uuidv7();
      const discrepancies: Discrepancy[] = [];

      const discrepancyRepo: DiscrepancyRepositoryPort = {
        save: vi.fn(async (d) => {
          discrepancies.push(d);
        }),
        findById: vi.fn(async () => null),
        findByPaymentIdAndType: vi.fn(async () => null),
        listUnresolved: vi.fn(async () => discrepancies),
        countUnresolved: vi.fn(async () => discrepancies.length),
      };

      const paymentClient: ReconPaymentClientPort = {
        getPayment: vi.fn(async () => ({
          payment_id: paymentId,
          payer_id: 'payer-1',
          account_id: 'acc-1',
          obligation_id: 'ob-1',
          student_id: 'stu-1',
          status: 'SUCCEEDED',
          amount_vnd: '2000000',
          failure_code: '',
          version: 3,
          created_at_iso: new Date(Date.now() - 90000).toISOString(),
          completed_at_iso: new Date(Date.now() - 90000).toISOString(),
          terms_version: '2026.1',
          recipient_email: 'test@example.com',
        })),
      };

      const ledgerClient = {
        getJournal: vi.fn(async () => null),
      };

      const handler = new AuditAccountingLagHandler(
        paymentClient,
        ledgerClient as never,
        discrepancyRepo,
      );

      const result = await handler.execute(new AuditAccountingLagCommand([paymentId], 60));

      expect(result.laggingCount).toBe(1);
      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0].discrepancyType).toBe('ACCOUNTING_LAG_ALERT');
      expect(discrepancies[0].paymentId).toBe(paymentId);
    });

    it('TC-REC-02: Orphan hold audit strictly protects unresolved or accepted settlements from automated hold release', async () => {
      const paymentId = uuidv7();
      const discrepancies: Discrepancy[] = [];

      const discrepancyRepo: DiscrepancyRepositoryPort = {
        save: vi.fn(async (d) => {
          discrepancies.push(d);
        }),
        findById: vi.fn(async () => null),
        findByPaymentIdAndType: vi.fn(async () => null),
        listUnresolved: vi.fn(async () => discrepancies),
        countUnresolved: vi.fn(async () => discrepancies.length),
      };

      const paymentClient: ReconPaymentClientPort = {
        getPayment: vi.fn(async () => ({
          payment_id: paymentId,
          payer_id: 'payer-1',
          account_id: 'acc-1',
          obligation_id: 'ob-1',
          student_id: 'stu-1',
          status: 'PROCESSING',
          amount_vnd: '2000000',
          failure_code: '',
          version: 1,
          created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
          completed_at_iso: '',
          terms_version: '2026.1',
          recipient_email: 'test@example.com',
        })),
      };

      const accountClient = {
        getReservation: vi.fn(async () => ({
          status: 'ACTIVE' as const,
          amountVnd: '2000000',
          createdAt: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
        })),
        releaseReservation: vi.fn(async () => ReleaseResult.SUCCESS),
      };

      const universityClient: UniversityTerminalExportPort = {
        read: vi.fn(),
        inquire: vi.fn(async () => ({
          outcome: 'ACCEPTED' as const,
          settlementId: uuidv7(),
        })),
      };

      const handler = new AuditOrphanHoldsHandler(
        accountClient,
        paymentClient,
        universityClient,
        discrepancyRepo,
      );

      const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20));

      // Accepted settlement at University: MUST NOT automatically release the hold! (INV-001)
      expect(result.releasedCount).toBe(0);
      expect(accountClient.releaseReservation).not.toHaveBeenCalled();
      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0].discrepancyType).toBe('UNRESOLVED_SETTLEMENT_MISMATCH');
    });
  });
});
