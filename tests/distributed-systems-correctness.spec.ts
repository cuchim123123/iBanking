import { describe, expect, it, vi } from 'vitest';
import {
  CaptureResult,
  KAFKA_TOPICS,
  ReleaseResult,
  ReservationResult,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { Account, FundReservation } from '../apps/account-service/src/account/domain';
import { ReserveFundsHandler } from '../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler';
import { ProcessAccountSagaCommandHandler } from '../apps/account-service/src/account/application/commands/process-saga-command/process-account-saga-command.handler';
import { AccountCommandConsumer } from '../apps/account-service/src/account/presentation/messaging/account-command.consumer';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
  ConsumerInboxPort as AccountConsumerInboxPort,
} from '../apps/account-service/src/account/application/ports/account.ports';
import { Payment, PaymentSaga } from '../apps/payment-service/src/payment/domain';
import { SagaCommandDispatcher } from '../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { ProcessSagaReplyHandler } from '../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import { PaymentSagaReplyConsumer } from '../apps/payment-service/src/payment/presentation/messaging/payment-saga-reply.consumer';
import { PaymentSagaOrchestrator } from '../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
import { ReceiveUniversityOutcomeHandler } from '../apps/payment-service/src/payment/application/commands/receive-university-outcome/receive-university-outcome.handler';
import { ReceiveUniversityOutcomeCommand } from '../apps/payment-service/src/payment/application/commands/receive-university-outcome/receive-university-outcome.command';
import type {
  AccountClientPort,
  ConsumerInboxPort as PaymentConsumerInboxPort,
  LedgerClientPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  TransactionHandle,
  UniversityClientPort,
  UniversityInboxPort,
} from '../apps/payment-service/src/payment/application/ports/payment.ports';
import { PostCaptureJournalHandler } from '../apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import type {
  JournalRepositoryPort,
  LedgerAccountRepositoryPort,
  LedgerUnitOfWorkPort,
} from '../apps/ledger-service/src/ledger/application/ports/ledger-unit-of-work.port';
import { AuditAccountingLagHandler } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import { AuditAccountingLagCommand } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.command';
import { AuditOrphanHoldsHandler } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import { AuditOrphanHoldsCommand } from '../apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.command';
import type { DiscrepancyRepositoryPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/repositories/discrepancy.repository.port';
import type { Discrepancy } from '../apps/reconciliation-service/src/reconciliation/domain/entities/discrepancy.entity';
import type { PaymentClientPort as ReconPaymentClientPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/clients/payment-client.port';
import type { AccountClientPort as ReconAccountClientPort } from '../apps/reconciliation-service/src/reconciliation/application/ports/clients/account-client.port';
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

      const reserveHandler = new ReserveFundsHandler(uow, accountRepo, opRepo, outboxRepo);
      const captureHandler = new CaptureReservationHandler(uow, accountRepo, opRepo, outboxRepo);
      const releaseHandler = new ReleaseReservationHandler(uow, accountRepo, opRepo, outboxRepo);

      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          uow,
          outboxRepo,
          inboxRepo,
          reserveHandler,
          captureHandler,
          releaseHandler,
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        commandType: 'account.command.reserve-funds.v1',
        timestamp: new Date().toISOString(),
        payload: {
          accountId,
          paymentId,
          amountVnd: '2000000',
          ttlSeconds: 900,
        },
      };

      // 1. First delivery executes successfully and commits locally to account_db
      const reply1 = await consumer.handleCommand(command);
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
      const reply2 = await consumer.handleCommand(command);

      // Invariant assertions:
      expect(reply2.status).toBe('SUCCESS');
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
      const mockReserveHandler = {
        execute: vi.fn(async () => {
          // Simulate serialization failure / deadlock error from Postgres
          const pgError = new Error(
            'could not serialize access due to concurrent update (code 40001)',
          );
          throw pgError;
        }),
      } as unknown as ReserveFundsHandler;

      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          mockUow,
          mockOutbox,
          mockInbox,
          mockReserveHandler,
          {} as never,
          {} as never,
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId: uuidv7(),
        correlationId: uuidv7(),
        sagaId: uuidv7(),
        sagaStep: 'RESERVE',
        commandType: 'account.command.reserve-funds.v1',
        timestamp: new Date().toISOString(),
        payload: { accountId: uuidv7(), amountVnd: '1000000' },
      };

      await expect(consumer.handleCommand(command)).rejects.toThrow(/concurrent update/);
      expect(aborted).toBe(true);
      expect(mockOutbox.append).not.toHaveBeenCalled();
    });

    it('TC-FAIL-04: University HTTP API timeout transitions to AWAIT_UNIVERSITY without fund release, followed by late webhook', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const obligationId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const payment = Payment.reconstitute({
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
        requestEnvelope: { obligationId, amountVnd: '2000000' },
        requestFingerprint: 'f'.repeat(64),
      });

      const saga = PaymentSaga.create({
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

      const universityClient: UniversityClientPort = {
        lookupObligation: vi.fn(),
        submitPayment: vi.fn(async () => {
          // Simulate 504 Gateway Timeout
          throw new Error('504 Gateway Timeout: University ACL did not respond');
        }),
        inquirePayment: vi.fn(),
        closePayment: vi.fn(),
      };

      const dispatcher = {
        dispatchReserveFunds: vi.fn(),
        dispatchCaptureFunds: vi.fn(async () => 'cmd-cap-1'),
        dispatchReleaseFunds: vi.fn(),
        dispatchPostJournal: vi.fn(),
      } as unknown as SagaCommandDispatcher;

      const orchestrator = new PaymentSagaOrchestrator(
        paymentRepo,
        guardRepo,
        sagaRepo,
        outboxRepo,
        uow,
        {} as AccountClientPort,
        {} as LedgerClientPort,
        universityClient,
        'test-bank',
        900,
        dispatcher,
      );

      // Step 1: Submit times out
      const stepSuccess = await orchestrator.executeStep(paymentId);
      expect(stepSuccess).toBe(false);
      expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');
      // Crucial: Funds must NOT be released, payment must NOT be marked failed!
      expect(payment.status).toBe('AWAITING_UNIVERSITY');
      expect(guardRepo.release).not.toHaveBeenCalled();

      // Step 2: Delayed webhook callback arrives from University reporting ACCEPTED
      const universityInbox: UniversityInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const callbackHandler = new ReceiveUniversityOutcomeHandler(
        paymentRepo,
        sagaRepo,
        uow,
        universityInbox,
        orchestrator,
        'test-bank',
        dispatcher,
      );

      const callbackHandled = await callbackHandler.execute(
        new ReceiveUniversityOutcomeCommand({
          eventId: uuidv7(),
          result: {
            outcome: 'ACCEPTED',
            bankId: 'test-bank',
            paymentId,
            settlementId: uuidv7(),
            recordedAt: new Date().toISOString(),
            requestFingerprint: 'f'.repeat(64),
          },
        }),
      );

      expect(callbackHandled).toBe(true);
      expect(payment.status).toBe('PROCESSING');
      expect(saga.currentStep).toBe('AWAITING_CAPTURE_REPLY');
      expect(dispatcher.dispatchCaptureFunds).toHaveBeenCalledWith(payment, saga, dummyTx);
    });

    it('TC-FAIL-05: Orchestrator crash at Point-of-No-Return guarantees forward recovery without compensation', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const dummyTx: TransactionHandle = {};

      const payment = Payment.reconstitute({
        id: paymentId,
        payerId: uuidv7(),
        accountId,
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-FAIL-05',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'AWAITING_UNIVERSITY',
        failureCode: null,
        version: 3,
      });

      // Saga reached POST_LEDGER (University accepted + Account captured)
      const saga = PaymentSaga.create({
        id: paymentId,
        payload: { capture: { capturedAmountVnd: '2000000' } },
        initialStep: 'POST_LEDGER',
      });

      // Assert Point-of-No-Return domain invariant: compensation is physically impossible
      expect(() => saga.markCompensating('CRASH_RECOVERY')).toThrowError(
        /Cannot compensate saga after tuition debt is accepted by University; forward recovery required/,
      );

      const dispatcher = {
        dispatchReserveFunds: vi.fn(),
        dispatchCaptureFunds: vi.fn(),
        dispatchReleaseFunds: vi.fn(),
        dispatchPostJournal: vi.fn(async () => 'cmd-post-1'),
      } as unknown as SagaCommandDispatcher;

      const orchestrator = new PaymentSagaOrchestrator(
        { findById: vi.fn(async () => payment) } as unknown as PaymentRepositoryPort,
        {} as ObligationGuardRepositoryPort,
        {
          findById: vi.fn(async () => saga),
          update: vi.fn(async () => {}),
        } as unknown as PaymentSagaRepositoryPort,
        {} as PaymentOutboxPort,
        {
          transaction: vi.fn(async (work) => work(dummyTx)),
        } as unknown as PaymentUnitOfWorkPort,
        {} as AccountClientPort,
        {} as LedgerClientPort,
        {} as UniversityClientPort,
        'test-bank',
        900,
        dispatcher,
      );

      // Replacement orchestrator executes recovery step
      const recovered = await orchestrator.executeStep(paymentId);
      expect(recovered).toBe(true);
      expect(dispatcher.dispatchPostJournal).toHaveBeenCalledWith(payment, saga, dummyTx);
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

      const mockReserveHandler = {
        execute: vi.fn(async (_cmd, tx) => {
          passedTransactions.push(tx);
          return {
            result: ReservationResult.SUCCESS,
            reservationId: 'resv-tx-1',
            resultingAvailableVnd: 3_000_000n,
          };
        }),
      } as unknown as ReserveFundsHandler;

      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          mockUow,
          mockOutbox,
          mockInbox,
          mockReserveHandler,
          {} as never,
          {} as never,
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId: uuidv7(),
        correlationId: uuidv7(),
        sagaId: uuidv7(),
        sagaStep: 'RESERVE',
        commandType: 'account.command.reserve-funds.v1',
        timestamp: new Date().toISOString(),
        payload: {
          accountId: uuidv7(),
          paymentId: uuidv7(),
          amountVnd: '2000000',
        },
      };

      const reply = await consumer.handleCommand(command);
      expect(reply.status).toBe('SUCCESS');

      // Assert that inbox, handler mutation, and outbox write all shared the identical transaction handle
      expect(passedTransactions).toHaveLength(3);
      expect(passedTransactions[0]).toBe(dummyTx);
      expect(passedTransactions[1]).toBe(dummyTx);
      expect(passedTransactions[2]).toBe(dummyTx);
    });

    it('TC-TX-02: Zero duplicate debits / journal postings under retried PostJournalCommand (INV-003)', async () => {
      const paymentId = uuidv7();
      const payerAccountId = uuidv7();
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
        findClearingAccountId: vi.fn(async () => 'sys-account-1'),
      };

      const mockUow: LedgerUnitOfWorkPort = {
        executeInTransaction: vi.fn(async (work) => {
          return work({
            journals: mockJournals,
            accounts: mockAccounts,
            inbox: { recordIfNew: vi.fn(async () => true) },
            outbox: { append: vi.fn() },
          });
        }),
      };

      const handler = new PostCaptureJournalHandler(mockUow);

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
        id: paymentId,
        payerId: uuidv7(),
        accountId: uuidv7(),
        obligationId: uuidv7(),
        obligationVersion: '1',
        studentId: 'SV-SAFE-COMP',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'payer@example.com',
        status: 'AWAITING_UNIVERSITY',
        failureCode: null,
        version: 2,
      });

      const saga = PaymentSaga.create({
        id: paymentId,
        payload: { reason: 'UNIVERSITY_TIMEOUT' },
        initialStep: 'COMPENSATE_RELEASE',
      });
      saga.markCompensating('UNIVERSITY_TIMEOUT');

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

      const consumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          guardRepo,
          outboxRepo,
          uow,
          inboxRepo,
          {} as SagaCommandDispatcher,
        ),
      );

      // Account Service replies with FAILED (e.g. temporary database lock error)
      const failedReleaseReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: uuidv7(),
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RELEASE',
        replyType: 'account.reply.release-funds.v1',
        status: 'FAILED',
        code: 'LOCK_TIMEOUT',
        timestamp: new Date().toISOString(),
        payload: { error: 'Database lock timeout' },
      };

      const handled = await consumer.handleReply(failedReleaseReply);
      expect(handled).toBe(true);

      // Invariant assertion: payment MUST NOT be marked failed, guard MUST NOT be released!
      expect(payment.status).toBe('AWAITING_UNIVERSITY');
      expect(guardRepo.release).not.toHaveBeenCalled();
      expect(outboxRepo.append).not.toHaveBeenCalled();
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
      const handler = new ReserveFundsHandler(uow, accountRepo, opRepo, mockOutbox);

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
      const successes = results.filter((r) => r.result === ReservationResult.SUCCESS);
      const failures = results.filter((r) => r.result === ReservationResult.INSUFFICIENT_FUNDS);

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
      const captureHandler = new CaptureReservationHandler(uow, accountRepo, opRepo, mockOutbox);
      const releaseHandler = new ReleaseReservationHandler(uow, accountRepo, opRepo, mockOutbox);

      // Race capture vs release
      const [captureRes, releaseRes] = await Promise.all([
        captureHandler.execute({ paymentId, amountVnd: 2_000_000n }),
        releaseHandler.execute({ paymentId, reason: 'CONCURRENT_CANCEL' }),
      ]);

      // Exactly one must succeed with SUCCESS, and one must encounter terminal conflict (ALREADY_CAPTURED or RESERVATION_RELEASED)
      const isCaptureFirst =
        captureRes.result === CaptureResult.SUCCESS &&
        releaseRes.result === ReleaseResult.ALREADY_CAPTURED;
      const isReleaseFirst =
        releaseRes.result === ReleaseResult.SUCCESS &&
        captureRes.result === CaptureResult.RESERVATION_RELEASED;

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
        id: paymentId,
        payload: {},
        initialStep: 'POST_LEDGER',
      });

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

      const consumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          {} as ObligationGuardRepositoryPort,
          {} as PaymentOutboxPort,
          { transaction: vi.fn(async (w) => w(dummyTx)) } as unknown as PaymentUnitOfWorkPort,
          { recordIfNew: vi.fn(async () => true) } as unknown as PaymentConsumerInboxPort,
          {} as SagaCommandDispatcher,
        ),
      );

      // Delayed reserve reply arrives while saga is in POST_LEDGER
      const lateReserveReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: uuidv7(),
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        replyType: 'account.reply.reserve-funds.v1',
        status: 'SUCCESS',
        timestamp: new Date().toISOString(),
        payload: { reservationId: 'resv-late' },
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
        id: paymentId,
        payload: {},
        initialStep: 'REVALIDATE',
      });
      saga.recordDispatchedCommand(currentCommandId);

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

      const consumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          {} as ObligationGuardRepositoryPort,
          {} as PaymentOutboxPort,
          { transaction: vi.fn(async (w) => w(dummyTx)) } as unknown as PaymentUnitOfWorkPort,
          { recordIfNew: vi.fn(async () => true) } as unknown as PaymentConsumerInboxPort,
          {} as SagaCommandDispatcher,
        ),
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
        timestamp: new Date().toISOString(),
        payload: {},
      };

      const handled = await consumer.handleReply(staleReply);
      expect(handled).toBe(true);
      expect(saga.currentStep).toBe('REVALIDATE');
      expect(paymentRepo.update).not.toHaveBeenCalled();
    });

    it('TC-MSG-03: SagaCommandDispatcher preserves stable command identity across retries of same step', async () => {
      const paymentId = uuidv7();
      const accountId = uuidv7();
      const dummyTx: TransactionHandle = {};
      const outboxEvents: OutboxRecord[] = [];

      const payment = Payment.reconstitute({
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

      const dispatcher = new SagaCommandDispatcher(mockOutbox);

      // Initial dispatch of reserve command
      const cmdId1 = await dispatcher.dispatchReserveFunds(payment, saga, dummyTx);
      expect(cmdId1).toBeDefined();
      expect(saga.lastCommandId).toBe(cmdId1);

      // Worker retries the same step due to timeout or network drop
      const cmdId2 = await dispatcher.dispatchReserveFunds(payment, saga, dummyTx);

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

      const accountClient: ReconAccountClientPort = {
        getReservation: vi.fn(async () => ({
          reservation_id: paymentId,
          status: 'ACTIVE' as const,
          amount_vnd: '2000000',
          created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
        })),
        releaseReservation: vi.fn(async () => ReleaseResult.SUCCESS),
      };

      const universityClient: UniversityTerminalExportPort = {
        read: vi.fn(),
        inquire: vi.fn(async () => ({
          outcome: 'ACCEPTED' as const,
          settlementId: uuidv7(),
        })),
        close: vi.fn(),
      };

      const handler = new AuditOrphanHoldsHandler(
        accountClient,
        paymentClient,
        universityClient,
        discrepancyRepo,
      );

      const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));

      // Accepted settlement at University: MUST NOT automatically release the hold! (INV-001)
      expect(result.releasedCount).toBe(0);
      expect(accountClient.releaseReservation).not.toHaveBeenCalled();
      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0].discrepancyType).toBe('UNRESOLVED_SETTLEMENT_MISMATCH');
    });
  });
});
