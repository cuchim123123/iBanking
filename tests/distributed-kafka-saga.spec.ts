import { claimForTest, workerFixture } from './support/saga-worker-fixture';
import { encodeSagaCommand } from '../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { capturedReservation, releasedReservation } from './support/fund-reservation-fixture';
import { accountSettlementFixture } from './support/account-settlement-fixture';
import { makeSagaReplyFixture } from './support/saga-reply-fixture';
import { Journal } from '../apps/ledger-service/src/ledger/domain/entities/journal.entity';
import type { ParticipantEvidence } from '../apps/payment-service/src/payment/domain/participant-evidence';
import {
  acceptedUniversityEvidence,
  prepareUniversityHold,
} from './support/university-evidence-fixture';
import { describe, expect, it, vi } from 'vitest';
import type { PoolClient, QueryResult } from 'pg';
import {
  SAGA_COMMAND_TOPICS,
  formatUtcMicrosecondIso,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { Account, FundReservation } from '../apps/account-service/src/account/domain';
import { ProcessAccountSagaCommandHandler } from '../apps/account-service/src/account/application/commands/process-account-saga-command/process-account-saga-command.handler';
import { AccountCommandConsumer } from '../apps/account-service/src/account/infrastructure/messaging/account-command.consumer';
import { ProcessLedgerSagaCommandHandler } from '../apps/ledger-service/src/ledger/application/commands/process-ledger-saga-command/process-ledger-saga-command.handler';
import { LedgerCommandConsumer } from '../apps/ledger-service/src/ledger/infrastructure/messaging/ledger-command.consumer';
import { bindLedgerSagaInbox } from '../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import type { ConsumerInboxEntry } from '../apps/ledger-service/src/ledger/application/ports/consumer-inbox.port';
import { Payment, PaymentSaga } from '../apps/payment-service/src/payment/domain';
import { SagaCommandDispatcher } from '../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { UniversityDispatchRunner } from '../apps/payment-service/src/payment/application/saga/university-dispatch.runner';
import { ApplyUniversityOutcomeHandler } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler';
import type { UniversityGatewayPort } from '../apps/payment-service/src/payment/application/ports/university-gateway.port';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
  ConsumerInboxPort as AccountConsumerInboxPort,
} from '../apps/account-service/src/account/application/ports/account.ports';
import type {
  ConsumerInboxPort as PaymentConsumerInboxPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../apps/payment-service/src/payment/application/ports/payment.ports';
import type { LedgerUnitOfWorkPort } from '../apps/ledger-service/src/ledger/application/ports/ledger-unit-of-work.port';

function reservationEvidence(reservation: FundReservation): ParticipantEvidence {
  return {
    kind: 'RESERVATION',
    paymentId: reservation.id,
    accountId: reservation.accountId,
    amountVnd: reservation.amountVnd,
    status: reservation.status,
  };
}

function journalEvidence(journal: Journal): ParticipantEvidence {
  return {
    kind: 'JOURNAL',
    paymentId: journal.paymentId,
    journalId: journal.id,
    operation: journal.operation,
    entries: journal.entries.map((entry) => ({
      accountId: entry.accountId,
      amountVnd: entry.signedAmountVnd,
    })),
  };
}

interface OutboxRecord {
  topic: string;
  partitionKey: string;
  eventType: string;
  payload: SagaCommandEnvelope | SagaReplyEnvelope | Record<string, unknown>;
}

describe('Distributed Kafka-Orchestrated Saga & Failure Recovery Tests', () => {
  const accountId = '01933df5-0000-7000-8000-000000000001';
  const customerId = '01933df5-0000-7000-8000-000000000002';
  const paymentId = '01933df5-0000-7000-8000-000000000003';
  const obligationId = '01933df5-0000-7000-8000-000000000004';

  describe('TC-KAFKA-SAGA-01: End-to-End Event-Driven Happy Path Workflow', () => {
    it('executes full asynchronous Saga across Payment, Account, University ACL, and Ledger to SUCCEEDED', async () => {
      // 1. Account Service In-Memory Database Harness
      let currentAccount = Account.create({
        id: accountId,
        customerId,
        accountNumber: 'VND-001',
        postedBalanceVnd: 5_000_000n,
      });

      const reservations = new Map<string, FundReservation>();
      const accountInbox = new Set<string>();
      const accountOutboxEvents: OutboxRecord[] = [];

      const accountUow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
          const client = {
            query: vi.fn(async (sql: string, params: unknown[] = []): Promise<QueryResult> => {
              if (sql.includes('consumer_inbox')) {
                const eventId = params[1] as string;
                if (accountInbox.has(eventId)) {
                  return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
                }
                accountInbox.add(eventId);
                return {
                  rows: [{ event_id: eventId }],
                  command: '',
                  rowCount: 1,
                  oid: 0,
                  fields: [],
                };
              }
              return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
            }),
          } as unknown as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const accountRepo: AccountReservationPort = {
        findByIdForUpdate: vi.fn(async (id: string) =>
          id === currentAccount.id ? currentAccount : null,
        ),
        findByCustomerId: vi.fn(async () => currentAccount),
        findByCustomerIdForUpdate: vi.fn(async () => currentAccount),
        findByIdWithReservationForUpdate: vi.fn(async (id: string, pid: string) => ({
          account: id === currentAccount.id ? currentAccount : null,
          reservation: reservations.get(pid.toLowerCase()) ?? null,
        })),
        findByReservationIdForUpdate: vi.fn(async (pid: string) => {
          const reservation = reservations.get(pid.toLowerCase()) ?? null;
          return reservation ? { account: currentAccount, reservation } : null;
        }),
        save: vi.fn(),
        update: vi.fn(async (acc: Account) => {
          currentAccount = acc;
        }),
        updatePostedBalance: vi.fn(async () => true),
        saveReservation: vi.fn(async (res: FundReservation) => {
          if (reservations.has(res.id)) return false;
          reservations.set(res.id, res);
          return true;
        }),
        updateReservation: vi.fn(async (res: FundReservation) => {
          reservations.set(res.id, res);
        }),
      };

      const accountOpsRepo: AccountOperationRepositoryPort = { record: vi.fn() };
      const accountOutbox: AccountOutboxPort = {
        append: vi.fn(async (event) => {
          accountOutboxEvents.push({
            topic: event.topic,
            partitionKey: event.partitionKey,
            eventType: event.eventType,
            payload: event.payload as Record<string, unknown>,
          });
        }),
      };

      const accountConsumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountSettlementFixture(accountUow, accountRepo, accountOpsRepo, accountOutbox),
          uuidv7,
          () => new Date(),
        ),
      );

      // 2. Ledger Service In-Memory Database Harness
      const ledgerInbox = new Map<string, ConsumerInboxEntry>();
      const ledgerJournals = new Map<string, Journal>();
      const ledgerOutboxEvents: OutboxRecord[] = [];
      const ledgerUow: LedgerUnitOfWorkPort = {
        executeInTransaction: async (work) =>
          work({
            journals: {
              findByPaymentId: async (id) => ledgerJournals.get(id) ?? null,
              save: async (journal) => {
                if (ledgerJournals.has(journal.paymentId)) return false;
                ledgerJournals.set(journal.paymentId, journal);
                return true;
              },
            },
            accounts: { findClearingAccountId: async () => obligationId },
            inbox: bindLedgerSagaInbox(
              {
                recordIfNew: async (_, id, eventType, payloadHash) => {
                  if (ledgerInbox.has(id)) return false;
                  ledgerInbox.set(id, {
                    eventType,
                    payloadHash: payloadHash ?? null,
                    replyEnvelope: null,
                  });
                  return true;
                },
                findEntry: async (_, id) => ledgerInbox.get(id) ?? null,
                saveReplyEnvelope: async (_, id, replyEnvelope) => {
                  const entry = ledgerInbox.get(id);
                  if (!entry) throw new Error('Fixture ledger inbox claim is missing');
                  entry.replyEnvelope = replyEnvelope;
                },
              },
              {
                append: async (event) => {
                  ledgerOutboxEvents.push({
                    topic: event.topic,
                    partitionKey: event.partitionKey,
                    eventType: event.eventType,
                    payload: event.payload as SagaReplyEnvelope,
                  });
                },
              },
            ),
          }),
      };
      const ledgerConsumer = new LedgerCommandConsumer(
        new ProcessLedgerSagaCommandHandler(ledgerUow, uuidv7, () => new Date()),
      );

      // 3. Payment Service In-Memory Database Harness
      let currentPayment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: customerId,
        accountId,
        obligationId,
        obligationVersion: '1',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'student@example.com',
        status: 'PROCESSING',
        failureCode: null,
        version: 1,
      });

      let currentSaga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'AWAITING_RESERVE_REPLY',
      });

      const paymentOutboxEvents: OutboxRecord[] = [];
      const paymentInbox = new Set<string>();
      const obligationGuards = new Set<string>();
      obligationGuards.add(obligationId);

      const paymentUow: PaymentUnitOfWorkPort = {
        transaction: vi.fn(async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
          const client = {
            query: vi.fn(async (sql: string, params: unknown[] = []): Promise<QueryResult> => {
              if (sql.includes('consumer_inbox')) {
                const eventId = params[1] as string;
                if (paymentInbox.has(eventId)) {
                  return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
                }
                paymentInbox.add(eventId);
                return {
                  rows: [{ event_id: eventId }],
                  command: '',
                  rowCount: 1,
                  oid: 0,
                  fields: [],
                };
              }
              return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
            }),
          } as unknown as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => currentPayment),
        findByIdForUpdate: vi.fn(async () => currentPayment),
        save: vi.fn(),
        update: vi.fn(async (p: Payment) => {
          currentPayment = p;
        }),
      };

      const sagaRepo = {
        findById: vi.fn(async () => currentSaga),
        findByIdForUpdate: vi.fn(async () => currentSaga),
        save: vi.fn(),
        update: vi.fn(async (s: PaymentSaga) => {
          currentSaga = s;
        }),
        claimNextRunnable: vi.fn(),
      };

      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn(async () => true),
        release: vi.fn(async (pid: string) => {
          obligationGuards.delete(pid);
        }),
        findByObligationId: vi.fn(async () => null),
      };

      const paymentOutbox: PaymentOutboxPort = {
        append: vi.fn(async (event) => {
          paymentOutboxEvents.push({
            topic: event.topic,
            partitionKey: event.partitionKey,
            eventType: event.eventType,
            payload: event.payload as Record<string, unknown>,
          });
        }),
      };

      const dispatcher = new SagaCommandDispatcher(paymentOutbox, encodeSagaCommand);

      const paymentInboxPort: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const replyConsumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        guardRepo,
        paymentOutbox,
        paymentUow,
        paymentInboxPort,
        {
          inquire: async (id, step) => {
            if (step === 'POST_LEDGER') {
              const journal = ledgerJournals.get(id);
              return journal ? journalEvidence(journal) : null;
            }
            const reservation = reservations.get(id);
            return reservation ? reservationEvidence(reservation) : null;
          },
        },
      );

      const mockUniversityGateway: UniversityGatewayPort = {
        submitPayment: vi.fn(async () => ({
          outcome: 'ACCEPTED' as const,
          settlementId: uuidv7(),
          bankId: 'test-bank',
          paymentId,
          requestFingerprint: currentPayment.requestFingerprint!,
          recordedAt: new Date().toISOString(),
        })),
        inquirePayment: vi.fn(),
        closePayment: vi.fn(),
      };

      const dispatchRunner = new UniversityDispatchRunner(
        paymentRepo,
        workerFixture(sagaRepo),
        paymentUow,
        mockUniversityGateway,
        new ApplyUniversityOutcomeHandler(
          paymentRepo,
          workerFixture(sagaRepo),
          paymentUow,
          { record: vi.fn() },
          dispatcher,
          paymentOutbox,
          'test-bank',
        ),
        20,
      );

      // --- EXECUTE WORKFLOW STEP BY STEP ---

      // Step 1: Payment Orchestrator dispatches ReserveFundsCommand via Outbox
      const dummyClient = {} as PoolClient;
      const reserveCmdId = await dispatcher.dispatch(
        currentPayment,
        currentSaga,
        { step: 'RESERVE', ttlSeconds: 900 },
        new Date(),
        dummyClient,
      );
      expect(reserveCmdId).toBeDefined();
      expect(paymentOutboxEvents.length).toBe(1);
      expect(paymentOutboxEvents[0].topic).toBe(SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS);
      expect(paymentOutboxEvents[0].partitionKey).toBe(accountId);

      // Step 2: Account Service consumes ReserveFundsCommand
      const reserveCmdEnvelope = paymentOutboxEvents[0].payload as SagaCommandEnvelope;
      const reserveReplyEnvelope = await accountConsumer.handleCommand(
        reserveCmdEnvelope,
        accountId,
      );
      expect(reserveReplyEnvelope.status).toBe('SUCCESS');
      expect(currentAccount.reservedVnd).toBe(2_000_000n);
      expect(currentAccount.availableBalanceVnd).toBe(3_000_000n);
      expect(accountOutboxEvents.length).toBe(2);

      // Step 3: Payment Service consumes ReserveFundsReply
      const handledReserveReply = await replyConsumer.handleReply(reserveReplyEnvelope);
      expect(handledReserveReply).toBe(true);
      expect(currentSaga.currentStep).toBe('DISPATCH_UNIVERSITY');
      expect(currentPayment.status).toBe('AWAITING_UNIVERSITY');

      // Step 4: University Dispatch Runner executes HTTP settlement via ACL
      const dispatched = await dispatchRunner.dispatchSaga(claimForTest(currentSaga));
      expect(dispatched).toBe(true);
      expect(mockUniversityGateway.submitPayment).toHaveBeenCalled();
      expect(currentPayment.status).toBe('PROCESSING');
      expect(currentSaga.currentStep).toBe('AWAITING_CAPTURE_REPLY');

      // Find the CaptureFundsCommand emitted by dispatchRunner
      const captureCmdEvent = paymentOutboxEvents.find(
        (e) => e.eventType === 'account.command.capture-funds.v1',
      );
      expect(captureCmdEvent).toBeDefined();

      // Step 5: Account Service consumes CaptureFundsCommand (Account-First Capture!)
      const captureReplyEnvelope = await accountConsumer.handleCommand(
        captureCmdEvent?.payload as SagaCommandEnvelope,
        accountId,
      );
      expect(captureReplyEnvelope.status).toBe('SUCCESS');
      expect(currentAccount.postedBalanceVnd).toBe(3_000_000n);
      expect(currentAccount.reservedVnd).toBe(0n);

      // Step 6: Payment Service consumes CaptureFundsReply -> triggers PostJournalCommand
      const handledCaptureReply = await replyConsumer.handleReply(captureReplyEnvelope);
      expect(handledCaptureReply).toBe(true);
      expect(currentPayment.status).toBe('PROCESSING');
      expect(currentSaga.currentStep).toBe('AWAITING_LEDGER_REPLY');

      const ledgerCmdEvent = paymentOutboxEvents.find(
        (e) => e.eventType === 'ledger.command.post-journal.v1',
      );
      expect(ledgerCmdEvent).toBeDefined();

      // Step 7: Ledger Service consumes PostJournalCommand
      const ledgerReplyEnvelope = await ledgerConsumer.handleCommand(
        ledgerCmdEvent?.payload as SagaCommandEnvelope,
        paymentId,
      );
      expect(ledgerReplyEnvelope.status).toBe('SUCCESS');
      expect(ledgerJournals.size).toBe(1);
      expect(ledgerOutboxEvents).toHaveLength(1);
      expect(ledgerOutboxEvents[0].payload).toEqual(ledgerReplyEnvelope);

      // Step 8: Payment Service consumes PostJournalReply -> FINALIZATION
      const handledLedgerReply = await replyConsumer.handleReply(ledgerReplyEnvelope);
      expect(handledLedgerReply).toBe(true);
      expect(currentPayment.status).toBe('SUCCEEDED');
      expect(currentSaga.status).toBe('COMPLETED');
      expect(currentSaga.currentStep).toBe('FINALIZATION');
      expect(currentSaga.activeCommandId).toBeNull();
      expect(guardRepo.release).not.toHaveBeenCalled();

      // Public CQRS events emitted
      const capturedEvent = paymentOutboxEvents.find(
        (e) => e.eventType === 'banking.payment.captured.v1',
      );
      const emailEvent = paymentOutboxEvents.find(
        (e) => e.eventType === 'banking.email.receipt-requested.v1',
      );
      expect(capturedEvent).toBeDefined();
      expect(emailEvent).toBeDefined();
    });
  });

  describe('TC-KAFKA-SAGA-02: Idempotent Command Processing & Consumer Inbox Deduplication', () => {
    it('rejects duplicate ReserveFundsCommand without re-executing reservation or double-deducting balance', async () => {
      let currentAccount = Account.create({
        id: accountId,
        customerId,
        accountNumber: 'VND-001',
        postedBalanceVnd: 5_000_000n,
      });

      const reservations = new Map<string, FundReservation>();
      const accountInbox = new Set<string>();

      const accountUow: AccountUnitOfWorkPort = {
        transaction: vi.fn(async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
          const client = {
            query: vi.fn(async (sql: string, params: unknown[] = []): Promise<QueryResult> => {
              if (sql.includes('consumer_inbox')) {
                const eventId = params[1] as string;
                if (accountInbox.has(eventId)) {
                  return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
                }
                accountInbox.add(eventId);
                return {
                  rows: [{ event_id: eventId }],
                  command: '',
                  rowCount: 1,
                  oid: 0,
                  fields: [],
                };
              }
              return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
            }),
          } as unknown as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const accountRepo: AccountReservationPort = {
        findByIdForUpdate: vi.fn(async () => currentAccount),
        findByCustomerId: vi.fn(async () => currentAccount),
        findByCustomerIdForUpdate: vi.fn(async () => currentAccount),
        findByIdWithReservationForUpdate: vi.fn(async (_id: string, pid: string) => ({
          account: currentAccount,
          reservation: reservations.get(pid.toLowerCase()) ?? null,
        })),
        findByReservationIdForUpdate: vi.fn(async (pid: string) => {
          const reservation = reservations.get(pid.toLowerCase()) ?? null;
          return reservation ? { account: currentAccount, reservation } : null;
        }),
        save: vi.fn(),
        update: vi.fn(async (acc: Account) => {
          currentAccount = acc;
        }),
        updatePostedBalance: vi.fn(async () => true),
        saveReservation: vi.fn(async (res: FundReservation) => {
          if (reservations.has(res.id)) return false;
          reservations.set(res.id, res);
          return true;
        }),
        updateReservation: vi.fn(async (res: FundReservation) => {
          reservations.set(res.id, res);
        }),
      };

      const accountOpsRepo: AccountOperationRepositoryPort = { record: vi.fn() };
      const accountOutbox: AccountOutboxPort = { append: vi.fn() };

      const accountInboxPort: AccountConsumerInboxPort = {
        recordIfNew: vi.fn(async (_consumer, eventId) => {
          if (accountInbox.has(eventId)) return false;
          accountInbox.add(eventId);
          return true;
        }),
      };
      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountSettlementFixture(
            accountUow,
            accountRepo,
            accountOpsRepo,
            accountOutbox,
            accountInboxPort,
          ),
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
        timestamp: '2026-11-18T12:00:00.000000Z',
        payload: {
          accountId,
          paymentId,
          amountVnd: '1000000',
        },
      };

      // First delivery: succeeds and reserves 1,000,000 VND
      const reply1 = await consumer.handleCommand(command, accountId);
      expect(reply1.status).toBe('SUCCESS');
      expect(currentAccount.reservedVnd).toBe(1_000_000n);

      // Redelivery: detected by inbox / idempotency, balance remains exactly 1,000,000 VND reserved
      const reply2 = await consumer.handleCommand(command, accountId);
      expect(reply2.status).toBe('SUCCESS');
      expect(currentAccount.reservedVnd).toBe(1_000_000n);
    });
  });

  describe('TC-KAFKA-SAGA-03: Stale Worker & Late Reply Dropping', () => {
    it('gracefully drops late Reserve reply received after saga has moved to COMPENSATING', async () => {
      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: customerId,
        accountId,
        obligationId,
        obligationVersion: '1',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'student@example.com',
        status: 'FAILED',
        failureCode: 'UNIVERSITY_DECLINED',
        version: 2,
      });

      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'COMPENSATE_RELEASE',
      });
      saga.markCompensating('UNIVERSITY_DECLINED', new Date());
      const activeCommandId = uuidv7();
      saga.recordDispatchedCommand(activeCommandId, new Date());

      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => payment),
        findByIdForUpdate: vi.fn(async () => payment),
        save: vi.fn(),
        update: vi.fn(),
      };
      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => saga),
        save: vi.fn(),
        update: vi.fn(),
        claimNextRunnable: vi.fn(),
      };
      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn(),
        release: vi.fn(),
        findByObligationId: vi.fn(),
      };
      const outbox: PaymentOutboxPort = { append: vi.fn() };
      const uow: PaymentUnitOfWorkPort = {
        transaction: vi.fn(async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
          const client = {
            query: vi.fn(async (): Promise<QueryResult> => ({
              rows: [{ event_id: 'reply-1' }],
              command: '',
              rowCount: 1,
              oid: 0,
              fields: [],
            })),
          } as unknown as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };
      const inbox: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const replyConsumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        guardRepo,
        outbox,
        uow,
        inbox,
        { inquire: async () => null },
      );

      const lateReserveReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: activeCommandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        replyType: 'account.reply.reserve-funds.v1',
        status: 'SUCCESS',
        timestamp: '2026-11-18T12:00:00.000000Z',
        payload: { result: 'SUCCESS', reservationId: paymentId, resultingAvailableVnd: '100' },
      };

      // Consumer receives late reply
      const handled = await replyConsumer.handleReply(lateReserveReply);

      expect(handled).toBe(true);
      expect(paymentRepo.update).not.toHaveBeenCalled();
      expect(sagaRepo.update).not.toHaveBeenCalled();
      expect(saga.status).toBe('COMPENSATING');
    });
  });

  describe('TC-KAFKA-SAGA-04: Definitive University Rejection & Compensation Flow', () => {
    it('dispatches ReleaseFundsCommand upon University rejection and marks payment FAILED after release acknowledgment', async () => {
      const cutoff = new Date(Date.now() + 900_000);
      let currentPayment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: customerId,
        accountId,
        obligationId,
        obligationVersion: '1',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'student@example.com',
        status: 'AWAITING_UNIVERSITY',
        failureCode: null,
        version: 1,
        acceptUntil: cutoff,
        requestEnvelope: {
          obligationId,
          expectedVersion: '1',
          amountVnd: '2000000',
          currency: 'VND',
          acceptUntil: cutoff.toISOString(),
        },
        requestFingerprint: 'a'.repeat(64),
      });

      let currentSaga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'DISPATCH_UNIVERSITY',
      });

      const outboxEvents: OutboxRecord[] = [];
      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => currentPayment),
        findByIdForUpdate: vi.fn(async () => currentPayment),
        save: vi.fn(),
        update: vi.fn(async (p: Payment) => {
          currentPayment = p;
        }),
      };
      const sagaRepo = {
        findById: vi.fn(async () => currentSaga),
        findByIdForUpdate: vi.fn(async () => currentSaga),
        save: vi.fn(),
        update: vi.fn(async (s: PaymentSaga) => {
          currentSaga = s;
        }),
        claimNextRunnable: vi.fn(),
      };
      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn(),
        release: vi.fn(),
        findByObligationId: vi.fn(),
      };
      const outbox: PaymentOutboxPort = {
        append: vi.fn(async (e) => {
          outboxEvents.push({
            topic: e.topic,
            partitionKey: e.partitionKey,
            eventType: e.eventType,
            payload: e.payload as Record<string, unknown>,
          });
        }),
      };
      const uow: PaymentUnitOfWorkPort = {
        transaction: vi.fn(async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
          const client = {
            query: vi.fn(async (): Promise<QueryResult> => ({
              rows: [{ event_id: 'inbox-1' }],
              command: '',
              rowCount: 1,
              oid: 0,
              fields: [],
            })),
          } as unknown as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const dispatcher = new SagaCommandDispatcher(outbox, encodeSagaCommand);
      const mockUniversityGateway: UniversityGatewayPort = {
        submitPayment: vi.fn(async () => ({
          outcome: 'REJECTED' as const,
          code: 'ALREADY_PAID' as const,
          bankId: 'test-bank',
          paymentId,
          requestFingerprint: currentPayment.requestFingerprint!,
          recordedAt: new Date().toISOString(),
        })),
        inquirePayment: vi.fn(),
        closePayment: vi.fn(),
      };

      const dispatchRunner = new UniversityDispatchRunner(
        paymentRepo,
        workerFixture(sagaRepo),
        uow,
        mockUniversityGateway,
        new ApplyUniversityOutcomeHandler(
          paymentRepo,
          workerFixture(sagaRepo),
          uow,
          { record: vi.fn() },
          dispatcher,
          outbox,
          'test-bank',
        ),
        20,
      );

      // 1. University rejects
      const dispatched = await dispatchRunner.dispatchSaga(claimForTest(currentSaga));
      expect(dispatched).toBe(true);
      expect(currentSaga.status).toBe('COMPENSATING');

      // 2. ReleaseFundsCommand is dispatched via outbox
      const releaseCmd = outboxEvents.find(
        (e) => e.eventType === 'account.command.release-funds.v1',
      );
      expect(releaseCmd).toBeDefined();

      // 3. Reply consumer receives Release reply
      const paymentInboxPort: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const reservation = releasedReservation(
        FundReservation.create({
          id: paymentId,
          accountId,
          amountVnd: currentPayment.amountVnd,
          ttlSeconds: 900,
        }),
        'ALREADY_PAID',
      );
      const replyConsumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        guardRepo,
        outbox,
        uow,
        paymentInboxPort,
        { inquire: async () => reservationEvidence(reservation) },
      );

      const releaseReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: (releaseCmd?.payload as SagaCommandEnvelope).commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RELEASE',
        replyType: 'account.reply.release-funds.v1',
        status: 'SUCCESS',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: { result: 'SUCCESS', releasedAtIso: reservation.resolvedAt!.toISOString() },
      };

      await replyConsumer.handleReply(releaseReply);

      expect(currentPayment.status).toBe('FAILED');
      expect(currentPayment.failureCode).toBe('ALREADY_PAID');
      expect(currentSaga.status).toBe('FAILED');
      expect(guardRepo.release).toHaveBeenCalledWith(paymentId, expect.anything());
    });
  });

  describe('TC-KAFKA-SAGA-05: Ledger Transient Outage & Point-of-No-Return Forward Recovery', () => {
    it('holds captured funds safely during Ledger failure and recovers forward without releasing funds', async () => {
      const payment = Payment.reconstitute({
        createdAt: new Date(),
        id: paymentId,
        payerId: customerId,
        accountId,
        obligationId,
        obligationVersion: '1',
        amountVnd: '2000000',
        termsVersion: '2026.1',
        recipientEmail: 'student@example.com',
        status: 'PROCESSING',
        failureCode: null,
        version: 1,
      });

      prepareUniversityHold(payment, 'test-bank');
      expect(
        payment.recordUniversityEvidence(
          acceptedUniversityEvidence(payment, 'test-bank'),
          'test-bank',
          true,
        ),
      ).toBe('APPLIED');
      const saga = PaymentSaga.create({
        now: new Date(),
        id: paymentId,
        payload: {},
        initialStep: 'CAPTURE_ACCOUNT',
      });

      const outboxEvents: OutboxRecord[] = [];
      const paymentRepo: PaymentRepositoryPort = {
        findById: vi.fn(async () => payment),
        findByIdForUpdate: vi.fn(async () => payment),
        save: vi.fn(),
        update: vi.fn(),
      };
      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => saga),
        save: vi.fn(),
        update: vi.fn(),
        claimNextRunnable: vi.fn(),
      };
      const guardRepo: ObligationGuardRepositoryPort = {
        claim: vi.fn(),
        release: vi.fn(),
        findByObligationId: vi.fn(),
      };
      const outbox: PaymentOutboxPort = {
        append: vi.fn(async (e) => {
          outboxEvents.push({
            topic: e.topic,
            partitionKey: e.partitionKey,
            eventType: e.eventType,
            payload: e.payload as Record<string, unknown>,
          });
        }),
      };
      const uow: PaymentUnitOfWorkPort = {
        transaction: vi.fn(async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
          const client = {
            query: vi.fn(async (): Promise<QueryResult> => ({
              rows: [{ event_id: 'inbox-1' }],
              command: '',
              rowCount: 1,
              oid: 0,
              fields: [],
            })),
          } as unknown as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const inbox: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };
      const reservation = capturedReservation(
        FundReservation.create({
          id: paymentId,
          accountId,
          amountVnd: payment.amountVnd,
          ttlSeconds: 900,
        }),
      );
      const captureCommandId = uuidv7();
      saga.recordDispatchedCommand(captureCommandId, new Date());
      let postedJournal: Journal | null = null;
      const replyConsumer = makeSagaReplyFixture(
        paymentRepo,
        sagaRepo,
        guardRepo,
        outbox,
        uow,
        inbox,
        {
          inquire: async (_id, step) =>
            step === 'POST_LEDGER'
              ? postedJournal && journalEvidence(postedJournal)
              : reservationEvidence(reservation),
        },
      );

      // Account capture succeeded
      const captureReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: captureCommandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'CAPTURE',
        replyType: 'account.reply.capture-funds.v1',
        status: 'SUCCESS',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: {
          result: 'SUCCESS',
          capturedAmountVnd: reservation.amountVnd.toString(),
          capturedAtIso: reservation.resolvedAt!.toISOString(),
        },
      };

      await replyConsumer.handleReply(captureReply);

      // Point of No Return: Saga awaits Ledger reply and dispatches PostJournalCommand
      expect(saga.currentStep).toBe('AWAITING_LEDGER_REPLY');
      const ledgerCmd = outboxEvents.find((e) => e.eventType === 'ledger.command.post-journal.v1');
      expect(ledgerCmd).toBeDefined();

      // Invariant: Funds are NEVER released after University acceptance
      expect(outboxEvents.some((e) => e.eventType === 'account.command.release-funds.v1')).toBe(
        false,
      );

      // Simulated recovery: Ledger commits before receiving its publication acknowledgment.
      postedJournal = Journal.createCapture({
        id: uuidv7(),
        paymentId,
        payerAccountId: accountId,
        clearingAccountId: obligationId,
        amountVnd: payment.amountVnd,
      });
      const ledgerReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: (ledgerCmd?.payload as SagaCommandEnvelope).commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'POST_LEDGER',
        replyType: 'ledger.reply.post-journal.v1',
        status: 'SUCCESS',
        timestamp: formatUtcMicrosecondIso(new Date()),
        payload: {
          result: 'COMMITTED',
          journalId: postedJournal.id,
          postedAtIso: postedJournal.postedAt.toISOString(),
        },
      };

      await replyConsumer.handleReply(ledgerReply);

      expect(payment.status).toBe('SUCCEEDED');
      expect(saga.status).toBe('COMPLETED');
      expect(saga.activeCommandId).toBeNull();
    });
  });
});
