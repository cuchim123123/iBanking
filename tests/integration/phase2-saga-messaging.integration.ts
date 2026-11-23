import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  sagaCommandEnvelopeSchema,
  sagaReplyEnvelopeSchema,
  VerifyChallengeResult,
  type SagaCommandEnvelope,
} from '@ibanking/contracts';
import {
  InboxPayloadConflictError,
  runPoolTransaction,
  runSqlMigrations,
  TransactionalOutboxRelay,
  type KafkaProducer,
} from '@ibanking/runtime';
import { ReserveFundsHandler } from '../../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../../apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../../apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler';
import { UpdateCustomerAccountHandler } from '../../apps/account-service/src/account/application/commands/update-customer-account/update-customer-account.handler';
import { PostgresAccountRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.repository';
import { PostgresCustomerRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-customer.repository';
import { PostgresFundReservationRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-fund-reservation.repository';
import { PostgresAccountOperationRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-outbox.repository';
import { PostgresConsumerInboxRepository as PostgresAccountInboxRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-consumer-inbox.repository';
import { PostgresAccountUnitOfWork } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.unit-of-work';
import { ScryptPasswordHasher } from '../../apps/account-service/src/account/infrastructure/security/scrypt-password-hasher';
import { ProcessAccountSagaCommandHandler } from '../../apps/account-service/src/account/application/commands/process-saga-command/process-account-saga-command.handler';
import { AccountCommandConsumer } from '../../apps/account-service/src/account/presentation/messaging/account-command.consumer';
import { Account } from '../../apps/account-service/src/account/domain/account.entity';
import { Customer } from '../../apps/account-service/src/account/domain/customer.entity';
import {
  Payment,
  PaymentSaga,
  StaleWorkerError,
} from '../../apps/payment-service/src/payment/domain';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresPaymentOperationsRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-operations.repository';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresObligationGuardRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository';
import { PostgresConsumerInboxRepository as PostgresPaymentInboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-consumer-inbox.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { SagaCommandDispatcher } from '../../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { ProcessSagaReplyHandler } from '../../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import { ProcessVerificationEventHandler } from '../../apps/payment-service/src/payment/application/commands/process-verification-event/process-verification-event.handler';
import { PaymentSagaReplyConsumer } from '../../apps/payment-service/src/payment/presentation/messaging/payment-saga-reply.consumer';
import { VerificationEventConsumer } from '../../apps/payment-service/src/payment/presentation/messaging/verification-event.consumer';
import { VerifyOtpCommand } from '../../apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.command';
import { VerifyOtpHandler } from '../../apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.handler';
import type { PaymentSagaOrchestrator } from '../../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);

const ACCOUNT_DB_URL = `postgresql://account_user:account_password@${PG_HOST}:${PG_PORT}/account_db`;
const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;

describe('Phase 2 Real PostgreSQL Saga & Messaging Integration Suite (VER-KFK-01, VER-WKR-01, VER-PC-01)', () => {
  let accountPool: Pool;
  let paymentPool: Pool;

  beforeAll(async () => {
    accountPool = new Pool({ connectionString: ACCOUNT_DB_URL, max: 10 });
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 10 });

    await Promise.all([
      runSqlMigrations(accountPool, 'apps/account-service/migrations'),
      runSqlMigrations(
        paymentPool,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    ]);
  });

  afterAll(async () => {
    await Promise.allSettled([accountPool?.end(), paymentPool?.end()]);
  });

  it('VER-KFK-01(a) & (b): replays cached FAILED ReserveFunds reply after balance top-up without creating orphan hold, and rejects conflicting payload hash', async () => {
    const customerRepo = new PostgresCustomerRepository(accountPool);
    const accountRepo = new PostgresAccountRepository(accountPool);
    const reservationRepo = new PostgresFundReservationRepository(accountPool);
    const operationRepo = new PostgresAccountOperationRepository(accountPool);
    const outboxRepo = new PostgresAccountOutboxRepository(accountPool);
    const inboxRepo = new PostgresAccountInboxRepository(accountPool);
    const uow = new PostgresAccountUnitOfWork(accountPool);
    const hasher = new ScryptPasswordHasher();

    const customerId = randomUUID();
    const accountId = randomUUID();
    const paymentId = randomUUID();
    const commandId = randomUUID();
    const username = `kfk_${customerId.slice(0, 8)}`;

    const passwordHash = await hasher.hashPassword('SecretPass123!');
    await uow.transaction(async (client) => {
      await customerRepo.save(
        Customer.create({
          id: customerId,
          username,
          passwordHash,
          fullName: 'Kafka Replay User',
          phone: '0909998888',
          email: `${username}@example.com`,
        }),
        client,
      );
      await accountRepo.save(
        Account.create({
          id: accountId,
          customerId,
          accountNumber: `ACC-${customerId.slice(0, 8)}`,
          postedBalanceVnd: 1_000_000n, // Only 1M VND
        }),
        client,
      );
    });

    const reserveHandler = new ReserveFundsHandler(
      uow,
      accountRepo,
      reservationRepo,
      operationRepo,
      outboxRepo,
    );
    const captureHandler = new CaptureReservationHandler(
      uow,
      accountRepo,
      reservationRepo,
      operationRepo,
      outboxRepo,
    );
    const releaseHandler = new ReleaseReservationHandler(
      uow,
      accountRepo,
      reservationRepo,
      operationRepo,
      outboxRepo,
    );
    const updateCustomerHandler = new UpdateCustomerAccountHandler(
      uow,
      customerRepo,
      accountRepo,
      outboxRepo,
      operationRepo,
    );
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
      timestamp: '2026-11-22T00:00:00.000000Z',
      payload: {
        accountId,
        paymentId,
        amountVnd: '3000000', // 3M VND > 1M VND balance -> INSUFFICIENT_FUNDS
        ttlSeconds: 900,
      },
    };

    expect(sagaCommandEnvelopeSchema.safeParse(command).success).toBe(true);

    // 1. First delivery fails with INSUFFICIENT_FUNDS
    const reply1 = await consumer.handleCommand(command);
    expect(sagaReplyEnvelopeSchema.safeParse(reply1).success).toBe(true);
    expect(reply1.status).toBe('FAILED');
    expect(reply1.code).toBe('INSUFFICIENT_FUNDS');

    // 2. Top up account balance to 10M VND
    await updateCustomerHandler.execute({
      customerId,
      postedBalanceVnd: 10_000_000n,
    });

    // 3. Redeliver exact same commandId after balance top-up:
    // Must replay cached FAILED reply with original replyId and leave reserved_vnd === 0!
    const reply2 = await consumer.handleCommand(command);
    expect(reply2.replyId).toBe(reply1.replyId);
    expect(reply2.status).toBe('FAILED');
    expect(reply2.code).toBe('INSUFFICIENT_FUNDS');

    const accountAfterReplay = await runPoolTransaction(accountPool, (client) =>
      accountRepo.findById(accountId, client),
    );
    expect(accountAfterReplay?.postedBalanceVnd).toBe(10_000_000n);
    expect(accountAfterReplay?.reservedVnd).toBe(0n);

    // 4. Redeliver same commandId with altered amountVnd -> throws InboxPayloadConflictError
    const conflictingCommand: SagaCommandEnvelope = {
      ...command,
      payload: {
        ...command.payload,
        amountVnd: '500000',
      },
    };
    await expect(consumer.handleCommand(conflictingCommand)).rejects.toThrow(
      InboxPayloadConflictError,
    );
  });

  it('VER-WKR-01 & VER-KFK-01(c): persists active_command_id with 15s command timeout, drops stale commandId replies, and fences stale worker leases', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const outboxRepo = new PostgresPaymentOutboxRepository();
    const guardRepo = new PostgresObligationGuardRepository(paymentPool);
    const inboxRepo = new PostgresPaymentInboxRepository(paymentPool);
    const uow = new PostgresPaymentUnitOfWork(paymentPool);
    const dispatcher = new SagaCommandDispatcher(outboxRepo);
    const replyConsumer = new PaymentSagaReplyConsumer(
      new ProcessSagaReplyHandler(
        paymentRepo,
        sagaRepo,
        guardRepo,
        outboxRepo,
        uow,
        inboxRepo,
        dispatcher,
      ),
    );

    const paymentId = randomUUID();
    const payerId = randomUUID();
    const accountId = randomUUID();
    const obligationId = randomUUID();

    const payment = Payment.create({
      id: paymentId,
      payerId,
      accountId,
      studentId: 'SV-200',
      obligationId,
      obligationVersion: 'v1',
      amountVnd: 2_000_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'payer@example.com',
    });
    payment.markProcessing();

    const saga = PaymentSaga.create({
      id: paymentId,
      payload: {},
      initialStep: 'REVALIDATE',
      initialStatus: 'RUNNING',
    });

    await uow.transaction(async (client) => {
      await paymentRepo.save(payment, client);
      await sagaRepo.save(saga, client);
    });

    // Dispatch ReserveFunds inside transaction BEFORE sagaRepo.update
    let dispatchedCommandId = '';
    await uow.transaction(async (client) => {
      saga.transitionTo('AWAITING_RESERVE_REPLY');
      dispatchedCommandId = await dispatcher.dispatchReserveFunds(payment, saga, client, 900);
      await sagaRepo.update(saga, client);
    });

    // Reload from PostgreSQL: active_command_id must equal dispatchedCommandId and next_attempt_at must be > now (no 0ms re-claim!)
    const dbSaga = await sagaRepo.findById(paymentId);
    expect(dbSaga?.activeCommandId).toBe(dispatchedCommandId);
    expect(dbSaga?.commandDispatchedAt).not.toBeNull();
    expect(dbSaga!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 5_000);

    // Send a stale reply with mismatched commandId -> must be dropped without transitioning saga
    await replyConsumer.handleReply({
      replyId: randomUUID(),
      commandId: randomUUID(), // wrong commandId!
      correlationId: paymentId,
      sagaId: paymentId,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: 'SUCCESS',
      code: 'SUCCESS',
      timestamp: '2026-11-22T00:00:00.000000Z',
      payload: {
        result: 'SUCCESS',
        reservationId: randomUUID(),
        resultingAvailableVnd: '8000000',
      },
    });

    const afterStaleReply = await sagaRepo.findById(paymentId);
    expect(afterStaleReply?.currentStep).toBe('AWAITING_RESERVE_REPLY');

    // Now test stale worker fencing: Worker 1 and Worker 2 load the same saga version
    const worker1Copy = await sagaRepo.findById(paymentId);
    const worker2Copy = await sagaRepo.findById(paymentId);
    expect(worker1Copy).not.toBeNull();
    expect(worker2Copy).not.toBeNull();

    worker2Copy!.transitionTo('DISPATCH_UNIVERSITY', { reserved: true });
    await uow.transaction((client) => sagaRepo.update(worker2Copy!, client));

    worker1Copy!.scheduleRetry(3000);
    await expect(
      uow.transaction((client) => sagaRepo.update(worker1Copy!, client)),
    ).rejects.toThrow(StaleWorkerError);
  });

  it('VER-PC-01(b) & (c): converges cleanly on both Async-Wins and Sync-Wins OTP verification races with exact count 1 otp-verified.v1 event', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const opsRepo = new PostgresPaymentOperationsRepository(paymentPool);
    const outboxRepo = new PostgresPaymentOutboxRepository();
    const inboxRepo = new PostgresPaymentInboxRepository(paymentPool);
    const uow = new PostgresPaymentUnitOfWork(paymentPool);

    const mockVerificationClient = {
      createChallenge: vi.fn(),
      verifyChallenge: vi.fn(),
    };
    const mockOrchestrator = {
      executeStep: vi.fn().mockResolvedValue(true),
    } as unknown as PaymentSagaOrchestrator;

    const asyncConsumer = new VerificationEventConsumer(
      new ProcessVerificationEventHandler(paymentRepo, sagaRepo, outboxRepo, uow, inboxRepo),
    );
    const syncHandler = new VerifyOtpHandler(
      paymentRepo,
      sagaRepo,
      opsRepo,
      outboxRepo,
      uow,
      mockVerificationClient,
      mockOrchestrator,
      'local-dev-otp-hmac-key-must-be-at-least-32-chars',
    );

    // Case 1: Async-Wins Race (VerificationEventConsumer commits PENDING_OTP -> PROCESSING while VerifyOtpHandler is awaiting verifyChallenge)
    const paymentIdAsync = randomUUID();
    const payerIdAsync = randomUUID();
    const paymentAsync = Payment.create({
      id: paymentIdAsync,
      payerId: payerIdAsync,
      accountId: randomUUID(),
      studentId: 'SV-301',
      obligationId: randomUUID(),
      obligationVersion: 'v1',
      amountVnd: 1_500_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'async@example.com',
    });
    const sagaAsync = PaymentSaga.create({
      id: paymentIdAsync,
      payload: {},
      initialStep: 'REVALIDATE',
      initialStatus: 'AWAITING_OTP',
    });

    await uow.transaction(async (client) => {
      await paymentRepo.save(paymentAsync, client);
      await sagaRepo.save(sagaAsync, client);
    });

    // When verifyChallenge is called by syncHandler, trigger asyncConsumer BEFORE verifyChallenge returns!
    mockVerificationClient.verifyChallenge.mockImplementationOnce(async () => {
      await asyncConsumer.handleEvent({
        eventId: randomUUID(),
        schemaVersion: 1,
        eventType: 'banking.verification.otp-verified.v1',
        occurredAtUs: '2026-11-22T00:00:00.000000Z',
        payload: {
          paymentId: paymentIdAsync,
          payerId: payerIdAsync,
          verifyIdempotencyKey: 'race-key-async',
        },
      });
      return {
        result: VerifyChallengeResult.SUCCESS,
        remaining_attempts: 2,
      };
    });

    const syncRes1 = await syncHandler.execute(
      new VerifyOtpCommand({
        payerId: payerIdAsync,
        key: 'race-key-async',
        paymentId: paymentIdAsync,
        otp: '123456',
      }),
    );

    expect(syncRes1).toEqual({ paymentId: paymentIdAsync, status: 'PROCESSING' });

    const outboxCountAsync = await paymentPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM payment_outbox_events
       WHERE aggregate_id = $1 AND event_type = 'banking.payment.otp-verified.v1'`,
      [paymentIdAsync],
    );
    expect(Number(outboxCountAsync.rows[0]!.count)).toBe(1);

    // Case 2: Sync-Wins Race (VerifyOtpHandler commits first, then VerificationEventConsumer arrives)
    const paymentIdSync = randomUUID();
    const payerIdSync = randomUUID();
    const paymentSync = Payment.create({
      id: paymentIdSync,
      payerId: payerIdSync,
      accountId: randomUUID(),
      studentId: 'SV-302',
      obligationId: randomUUID(),
      obligationVersion: 'v1',
      amountVnd: 1_500_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'sync@example.com',
    });
    const sagaSync = PaymentSaga.create({
      id: paymentIdSync,
      payload: {},
      initialStep: 'REVALIDATE',
      initialStatus: 'AWAITING_OTP',
    });

    await uow.transaction(async (client) => {
      await paymentRepo.save(paymentSync, client);
      await sagaRepo.save(sagaSync, client);
    });

    mockVerificationClient.verifyChallenge.mockResolvedValueOnce({
      result: VerifyChallengeResult.SUCCESS,
      remaining_attempts: 2,
    });

    const syncRes2 = await syncHandler.execute(
      new VerifyOtpCommand({
        payerId: payerIdSync,
        key: 'race-key-sync',
        paymentId: paymentIdSync,
        otp: '654321',
      }),
    );
    expect(syncRes2).toEqual({ paymentId: paymentIdSync, status: 'PROCESSING' });

    await asyncConsumer.handleEvent({
      eventId: randomUUID(),
      schemaVersion: 1,
      eventType: 'banking.verification.otp-verified.v1',
      occurredAtUs: '2026-11-22T00:00:00.000000Z',
      payload: {
        paymentId: paymentIdSync,
        payerId: payerIdSync,
        verifyIdempotencyKey: 'race-key-sync',
      },
    });

    const outboxCountSync = await paymentPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM payment_outbox_events
       WHERE aggregate_id = $1 AND event_type = 'banking.payment.otp-verified.v1'`,
      [paymentIdSync],
    );
    expect(Number(outboxCountSync.rows[0]!.count)).toBe(1);
  });

  it('VER-KFK-01(e) & (f): enforces single-leader advisory lock and per-key retry backoff ordering on TransactionalOutboxRelay', async () => {
    const partitionKeyBlocked = `blocked-key-${randomUUID()}`;
    const partitionKeyReady = `ready-key-${randomUUID()}`;
    const idDelayedEarlier = randomUUID();
    const idReadyLaterSameKey = randomUUID();
    const idReadyOtherKey = randomUUID();

    // Insert 3 rows:
    // 1. Delayed row on partitionKeyBlocked (next_attempt_at = now + 5 minutes)
    // 2. Ready row on partitionKeyBlocked (occurred_at later than #1 -> MUST be blocked by #1!)
    // 3. Ready row on partitionKeyReady (MUST publish cleanly!)
    await paymentPool.query(
      `INSERT INTO payment_outbox_events (
         id, aggregate_type, aggregate_id, aggregate_version, payer_id, event_type,
         payload, topic, partition_key, occurred_at, next_attempt_at
       ) VALUES
         ($1, 'Payment', $1, 1, $1, 'evt.1', '{"seq":1}'::jsonb, 'banking.payment.events.v1', $4, clock_timestamp() - interval '10 seconds', clock_timestamp() + interval '5 minutes'),
         ($2, 'Payment', $2, 2, $2, 'evt.2', '{"seq":2}'::jsonb, 'banking.payment.events.v1', $4, clock_timestamp() - interval '5 seconds', clock_timestamp()),
         ($3, 'Payment', $3, 1, $3, 'evt.3', '{"seq":3}'::jsonb, 'banking.payment.events.v1', $5, clock_timestamp() - interval '2 seconds', clock_timestamp())`,
      [
        idDelayedEarlier,
        idReadyLaterSameKey,
        idReadyOtherKey,
        partitionKeyBlocked,
        partitionKeyReady,
      ],
    );

    const publishedKeys: string[] = [];
    const mockProducer: Partial<KafkaProducer> = {
      send: vi.fn(async ({ messages }) => {
        for (const m of messages) {
          if (m.key) publishedKeys.push(String(m.key));
        }
        return [];
      }),
    };

    const relay1 = new TransactionalOutboxRelay({
      pool: paymentPool,
      producer: mockProducer as KafkaProducer,
      tableName: 'payment_outbox_events',
      batchSize: 50,
    });
    const relay2 = new TransactionalOutboxRelay({
      pool: paymentPool,
      producer: mockProducer as KafkaProducer,
      tableName: 'payment_outbox_events',
      batchSize: 50,
    });

    try {
      // Relay 1 acquires leader advisory lock; Relay 2 sees lock held and returns false
      await relay1.relayBatch();
      const relay2Result = await relay2.relayBatch();
      expect(relay2Result).toBe(false);

      // Verify idReadyOtherKey was published, while idReadyLaterSameKey was blocked by idDelayedEarlier!
      const checkRes = await paymentPool.query<{ id: string; published_at: Date | null }>(
        `SELECT id, published_at FROM payment_outbox_events WHERE id = ANY($1::uuid[])`,
        [[idDelayedEarlier, idReadyLaterSameKey, idReadyOtherKey]],
      );
      const byId = new Map(checkRes.rows.map((r) => [r.id, r.published_at]));
      expect(byId.get(idReadyOtherKey)).not.toBeNull();
      expect(byId.get(idDelayedEarlier)).toBeNull();
      expect(byId.get(idReadyLaterSameKey)).toBeNull();
    } finally {
      await relay1.stop();
      await relay2.stop();
      await paymentPool.query(`DELETE FROM payment_outbox_events WHERE id = ANY($1::uuid[])`, [
        [idDelayedEarlier, idReadyLaterSameKey, idReadyOtherKey],
      ]);
    }
  });
});
