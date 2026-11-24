import { describe, expect, it, vi } from 'vitest';
import type { PoolClient, QueryResult } from 'pg';
import {
  SAGA_COMMAND_TOPICS,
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
import { ProcessLedgerSagaCommandHandler } from '../apps/ledger-service/src/ledger/application/commands/process-ledger-command/process-ledger-saga-command.handler';
import { LedgerCommandConsumer } from '../apps/ledger-service/src/ledger/presentation/messaging/ledger-command.consumer';
import { Payment, PaymentSaga } from '../apps/payment-service/src/payment/domain';
import { SagaCommandDispatcher } from '../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { ProcessSagaReplyHandler } from '../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import { PaymentSagaReplyConsumer } from '../apps/payment-service/src/payment/presentation/messaging/payment-saga-reply.consumer';
import { UniversityDispatchRunner } from '../apps/payment-service/src/payment/application/saga/university-dispatch.runner';
import { HttpUniversityGatewayAdapter } from '../apps/payment-service/src/payment/infrastructure/acl/university/adapters/http-university-gateway.adapter';
import type { UniversityGatewayPort } from '../apps/payment-service/src/payment/application/ports/university-gateway.port';
import type { UniversityClientPort } from '../apps/payment-service/src/payment/application/ports/payment.ports';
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
import type { PostCaptureJournalHandler } from '../apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import type {
  LedgerUnitOfWorkPort,
  JournalRepositoryPort,
  LedgerAccountRepositoryPort,
} from '../apps/ledger-service/src/ledger/application/ports/ledger-unit-of-work.port';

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

      const reserveHandler = new ReserveFundsHandler(
        accountUow,
        accountRepo,
        accountOpsRepo,
        accountOutbox,
      );
      const captureHandler = new CaptureReservationHandler(
        accountUow,
        accountRepo,
        accountOpsRepo,
        accountOutbox,
      );
      const releaseHandler = new ReleaseReservationHandler(
        accountUow,
        accountRepo,
        accountOpsRepo,
        accountOutbox,
      );

      const accountInboxPort: AccountConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const accountConsumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountUow,
          accountOutbox,
          accountInboxPort,
          reserveHandler,
          captureHandler,
          releaseHandler,
        ),
      );

      // 2. Ledger Service In-Memory Database Harness
      const ledgerInbox = new Set<string>();
      const ledgerJournals = new Map<string, unknown>();
      const ledgerOutboxEvents: OutboxRecord[] = [];

      const ledgerUow: LedgerUnitOfWorkPort = {
        executeInTransaction: vi.fn(async (work) => {
          return work({
            journals: {} as JournalRepositoryPort,
            accounts: {} as LedgerAccountRepositoryPort,
            inbox: {
              recordIfNew: vi.fn(async (...args: unknown[]) => {
                const eventId = args[1] as string;
                if (ledgerInbox.has(eventId)) return false;
                ledgerInbox.add(eventId);
                return true;
              }),
            },
            outbox: {
              append: vi.fn(async (event) => {
                ledgerOutboxEvents.push({
                  topic: event.topic,
                  partitionKey: event.partitionKey,
                  eventType: event.eventType,
                  payload: event.payload,
                });
              }),
            },
          });
        }),
      };

      const postCaptureJournalHandler = {
        execute: vi.fn(async (cmd) => {
          const journalId = uuidv7();
          ledgerJournals.set(cmd.paymentId, { journalId, ...cmd });
          return { journalId, alreadyPosted: false, postedAtIso: new Date().toISOString() };
        }),
      } as unknown as PostCaptureJournalHandler;

      const ledgerConsumer = new LedgerCommandConsumer(
        new ProcessLedgerSagaCommandHandler(ledgerUow, postCaptureJournalHandler),
      );

      // 3. Payment Service In-Memory Database Harness
      let currentPayment = Payment.reconstitute({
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
        id: paymentId,
        payload: {},
        initialStep: 'REVALIDATE',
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

      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => currentSaga),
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

      const dispatcher = new SagaCommandDispatcher(paymentOutbox);

      const paymentInboxPort: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const replyConsumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          guardRepo,
          paymentOutbox,
          paymentUow,
          paymentInboxPort,
          dispatcher,
          'test-bank',
          900,
        ),
      );

      const mockUniversityGateway: UniversityGatewayPort = {
        lookupObligation: vi.fn(),
        submitTuitionSettlement: vi.fn().mockResolvedValue({
          outcome: 'CONFIRMED',
          settlementId: 'settle-888',
        }),
        inquireTuitionSettlement: vi.fn(),
        closeTuitionSettlement: vi.fn(),
      };

      const dispatchRunner = new UniversityDispatchRunner(
        paymentRepo,
        sagaRepo,
        paymentUow,
        mockUniversityGateway,
        dispatcher,
        900,
      );

      // --- EXECUTE WORKFLOW STEP BY STEP ---

      // Step 1: Payment Orchestrator dispatches ReserveFundsCommand via Outbox
      const dummyClient = {} as PoolClient;
      const reserveCmdId = await dispatcher.dispatchReserveFunds(
        currentPayment,
        currentSaga,
        dummyClient,
      );
      expect(reserveCmdId).toBeDefined();
      expect(paymentOutboxEvents.length).toBe(1);
      expect(paymentOutboxEvents[0].topic).toBe(SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS);
      expect(paymentOutboxEvents[0].partitionKey).toBe(accountId);

      // Step 2: Account Service consumes ReserveFundsCommand
      const reserveCmdEnvelope = paymentOutboxEvents[0].payload as SagaCommandEnvelope;
      const reserveReplyEnvelope = await accountConsumer.handleCommand(reserveCmdEnvelope);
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
      const dispatched = await dispatchRunner.dispatchSaga(currentSaga);
      expect(dispatched).toBe(true);
      expect(mockUniversityGateway.submitTuitionSettlement).toHaveBeenCalled();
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
      );
      expect(ledgerReplyEnvelope.status).toBe('SUCCESS');
      expect(ledgerJournals.size).toBe(1);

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

      const reserveHandler = new ReserveFundsHandler(
        accountUow,
        accountRepo,
        accountOpsRepo,
        accountOutbox,
      );

      const accountInboxPort: AccountConsumerInboxPort = {
        recordIfNew: vi.fn(async (_c, eventId) => {
          if (accountInbox.has(eventId)) return false;
          accountInbox.add(eventId);
          return true;
        }),
      };

      const consumer = new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(
          accountUow,
          accountOutbox,
          accountInboxPort,
          reserveHandler,
          null as unknown as CaptureReservationHandler,
          null as unknown as ReleaseReservationHandler,
        ),
      );

      const command: SagaCommandEnvelope = {
        commandId: 'cmd-dedup-1',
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
      const reply1 = await consumer.handleCommand(command);
      expect(reply1.status).toBe('SUCCESS');
      expect(currentAccount.reservedVnd).toBe(1_000_000n);

      // Redelivery: detected by inbox / idempotency, balance remains exactly 1,000,000 VND reserved
      const reply2 = await consumer.handleCommand(command);
      expect(reply2.status).toBe('SUCCESS');
      expect(currentAccount.reservedVnd).toBe(1_000_000n);
    });
  });

  describe('TC-KAFKA-SAGA-03: Stale Worker & Late Reply Dropping', () => {
    it('gracefully drops late Reserve reply received after saga has moved to COMPENSATING', async () => {
      const payment = Payment.reconstitute({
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
        id: paymentId,
        payload: {},
        initialStep: 'COMPENSATE_RELEASE',
      });
      saga.markCompensating('UNIVERSITY_DECLINED');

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
      const dispatcher = {} as SagaCommandDispatcher;
      const inbox: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };

      const replyConsumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          guardRepo,
          outbox,
          uow,
          inbox,
          dispatcher,
        ),
      );

      const lateReserveReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: uuidv7(),
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RESERVE',
        replyType: 'account.reply.reserve-funds.v1',
        status: 'SUCCESS',
        timestamp: '2026-11-18T12:00:00.000000Z',
        payload: { reservationId: paymentId },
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
      let currentPayment = Payment.reconstitute({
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
        acceptUntil: new Date(Date.now() + 900000),
      });

      let currentSaga = PaymentSaga.create({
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
      const sagaRepo: PaymentSagaRepositoryPort = {
        findById: vi.fn(async () => currentSaga),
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

      const dispatcher = new SagaCommandDispatcher(outbox);
      const mockUniversityGateway: UniversityGatewayPort = {
        lookupObligation: vi.fn(),
        submitTuitionSettlement: vi.fn().mockResolvedValue({
          outcome: 'DEFINITIVELY_DECLINED',
          code: 'OBLIGATION_ALREADY_PAID',
        }),
        inquireTuitionSettlement: vi.fn(),
        closeTuitionSettlement: vi.fn(),
      };

      const dispatchRunner = new UniversityDispatchRunner(
        paymentRepo,
        sagaRepo,
        uow,
        mockUniversityGateway,
        dispatcher,
      );

      // 1. University rejects
      const dispatched = await dispatchRunner.dispatchSaga(currentSaga);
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

      const replyConsumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          guardRepo,
          outbox,
          uow,
          paymentInboxPort,
          dispatcher,
        ),
      );

      const releaseReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: (releaseCmd?.payload as SagaCommandEnvelope).commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'RELEASE',
        replyType: 'account.reply.release-funds.v1',
        status: 'SUCCESS',
        timestamp: new Date().toISOString(),
        payload: { result: 'SUCCESS' },
      };

      await replyConsumer.handleReply(releaseReply);

      expect(currentPayment.status).toBe('FAILED');
      expect(currentPayment.failureCode).toBe('OBLIGATION_ALREADY_PAID');
      expect(currentSaga.status).toBe('FAILED');
      expect(guardRepo.release).toHaveBeenCalledWith(paymentId, expect.anything());
    });
  });

  describe('TC-KAFKA-SAGA-05: Ledger Transient Outage & Point-of-No-Return Forward Recovery', () => {
    it('holds captured funds safely during Ledger failure and recovers forward without releasing funds', async () => {
      const payment = Payment.reconstitute({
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
      });

      const saga = PaymentSaga.create({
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

      const dispatcher = new SagaCommandDispatcher(outbox);
      const inbox: PaymentConsumerInboxPort = {
        recordIfNew: vi.fn(async () => true),
      };
      const replyConsumer = new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          paymentRepo,
          sagaRepo,
          guardRepo,
          outbox,
          uow,
          inbox,
          dispatcher,
        ),
      );

      // Account capture succeeded
      const captureReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: uuidv7(),
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'CAPTURE',
        replyType: 'account.reply.capture-funds.v1',
        status: 'SUCCESS',
        timestamp: new Date().toISOString(),
        payload: { capturedAmountVnd: '2000000' },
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

      // Simulated recovery: Ledger recovers and returns COMMITTED
      const ledgerReply: SagaReplyEnvelope = {
        replyId: uuidv7(),
        commandId: (ledgerCmd?.payload as SagaCommandEnvelope).commandId,
        correlationId: paymentId,
        sagaId: paymentId,
        sagaStep: 'POST_LEDGER',
        replyType: 'ledger.reply.post-journal.v1',
        status: 'SUCCESS',
        timestamp: new Date().toISOString(),
        payload: { journalId: 'jour-recovered-1' },
      };

      await replyConsumer.handleReply(ledgerReply);

      expect(payment.status).toBe('SUCCEEDED');
      expect(saga.status).toBe('COMPLETED');
      expect(saga.activeCommandId).toBeNull();
    });
  });

  describe('TC-KAFKA-SAGA-06: Idempotent Retry vs Genuinely Conflicting Payment Safeguard', () => {
    it('Scenario 6A: Lost response retry returning ALREADY_PAID is confirmed via authoritative inquiry and funds are captured', async () => {
      const payment = Payment.reconstitute({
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
      });

      const saga = PaymentSaga.create({
        id: paymentId,
        payload: {},
        initialStep: 'DISPATCH_UNIVERSITY',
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
          const client = {} as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const mockClient: UniversityClientPort = {
        lookupObligation: vi.fn(),
        // Verification inquiry confirms payment was actually accepted!
        inquirePayment: vi.fn().mockResolvedValueOnce({
          outcome: 'ACCEPTED',
          settlementId: 'settle-recovered-1',
        }),
        // submitPayment returns ALREADY_PAID (due to lost original response)
        submitPayment: vi.fn().mockResolvedValueOnce({
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
        }),
        closePayment: vi.fn(),
      };

      const aclGateway = new HttpUniversityGatewayAdapter(mockClient);
      const dispatcher = new SagaCommandDispatcher(outbox);
      const runner = new UniversityDispatchRunner(
        paymentRepo,
        sagaRepo,
        uow,
        aclGateway,
        dispatcher,
      );

      const dispatched = await runner.dispatchSaga(saga);

      expect(dispatched).toBe(true);
      // Invariant: Because inquiry proved payment was accepted, Payment moves to PROCESSING and Saga awaits Capture reply
      expect(payment.status).toBe('PROCESSING');
      expect(saga.currentStep).toBe('AWAITING_CAPTURE_REPLY');
      const captureCmd = outboxEvents.find(
        (e) => e.eventType === 'account.command.capture-funds.v1',
      );
      expect(captureCmd).toBeDefined();

      // Crucial Financial Invariant: NO release command is dispatched!
      expect(outboxEvents.some((e) => e.eventType === 'account.command.release-funds.v1')).toBe(
        false,
      );
      expect(saga.status).toBe('RUNNING');
    });

    it('Scenario 6B: Genuinely conflicting payment where another user paid the debt triggers compensation and releases hold', async () => {
      const payment = Payment.reconstitute({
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
      });

      const saga = PaymentSaga.create({
        id: paymentId,
        payload: {},
        initialStep: 'DISPATCH_UNIVERSITY',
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
          const client = {} as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const mockClient: UniversityClientPort = {
        lookupObligation: vi.fn(),
        inquirePayment: vi.fn().mockResolvedValueOnce({
          // verification inquiry confirms this payment was rejected
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
        }),
        submitPayment: vi.fn().mockResolvedValueOnce({
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
        }),
        closePayment: vi.fn(),
      };

      const aclGateway = new HttpUniversityGatewayAdapter(mockClient);
      const dispatcher = new SagaCommandDispatcher(outbox);
      const runner = new UniversityDispatchRunner(
        paymentRepo,
        sagaRepo,
        uow,
        aclGateway,
        dispatcher,
      );

      const dispatched = await runner.dispatchSaga(saga);

      expect(dispatched).toBe(true);
      // Genuinely conflicting payment: transitions to COMPENSATING and emits ReleaseFundsCommand
      expect(saga.status).toBe('COMPENSATING');
      const releaseCmd = outboxEvents.find(
        (e) => e.eventType === 'account.command.release-funds.v1',
      );
      expect(releaseCmd).toBeDefined();
    });

    it('Scenario 6C: Inquiry failure on ALREADY_PAID retains hold as PENDING_ASYNC without releasing funds (INV-001)', async () => {
      const payment = Payment.reconstitute({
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
      });

      const saga = PaymentSaga.create({
        id: paymentId,
        payload: {},
        initialStep: 'DISPATCH_UNIVERSITY',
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
          const client = {} as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const mockClient: UniversityClientPort = {
        lookupObligation: vi.fn(),
        inquirePayment: vi.fn().mockRejectedValueOnce(new Error('Network timeout during inquiry')), // verification fails
        submitPayment: vi.fn().mockResolvedValueOnce({
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
        }),
        closePayment: vi.fn(),
      };

      const aclGateway = new HttpUniversityGatewayAdapter(mockClient);
      const dispatcher = new SagaCommandDispatcher(outbox);
      const runner = new UniversityDispatchRunner(
        paymentRepo,
        sagaRepo,
        uow,
        aclGateway,
        dispatcher,
      );

      const dispatched = await runner.dispatchSaga(saga);

      expect(dispatched).toBe(true);
      // Ambiguous outcome: transitions to AWAIT_UNIVERSITY, schedules retry, DOES NOT release funds!
      expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');
      expect(saga.status).toBe('RUNNING');
      expect(outboxEvents.some((e) => e.eventType === 'account.command.release-funds.v1')).toBe(
        false,
      );
      expect(outboxEvents.some((e) => e.eventType === 'account.command.capture-funds.v1')).toBe(
        false,
      );
    });

    it('Scenario 6D: Inquiry returning 404 after ALREADY_PAID retains hold as PENDING_ASYNC without releasing (404 does not prove rejection)', async () => {
      const payment = Payment.reconstitute({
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
      });

      const saga = PaymentSaga.create({
        id: paymentId,
        payload: {},
        initialStep: 'DISPATCH_UNIVERSITY',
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
          const client = {} as PoolClient;
          return work(client);
        }),
        read: vi.fn(),
      };

      const mockClient: UniversityClientPort = {
        lookupObligation: vi.fn(),
        inquirePayment: vi
          .fn()
          .mockResolvedValueOnce(null) // pre-flight
          .mockResolvedValueOnce(null), // verification inquiry returns 404 (read replica lag at University)
        submitPayment: vi.fn().mockResolvedValueOnce({
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
        }),
        closePayment: vi.fn(),
      };

      const aclGateway = new HttpUniversityGatewayAdapter(mockClient);
      const dispatcher = new SagaCommandDispatcher(outbox);
      const runner = new UniversityDispatchRunner(
        paymentRepo,
        sagaRepo,
        uow,
        aclGateway,
        dispatcher,
      );

      const dispatched = await runner.dispatchSaga(saga);

      expect(dispatched).toBe(true);
      // Invariant: 404 does NOT qualify as rejection evidence. Saga remains in AWAIT_UNIVERSITY, hold covered!
      expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');
      expect(saga.status).toBe('RUNNING');
      expect(outboxEvents.some((e) => e.eventType === 'account.command.release-funds.v1')).toBe(
        false,
      );
      expect(outboxEvents.some((e) => e.eventType === 'account.command.capture-funds.v1')).toBe(
        false,
      );
    });
  });
});
