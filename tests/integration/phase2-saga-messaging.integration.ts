import { encodeSagaCommand } from '../../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { HmacOtpFingerprint } from '../../apps/payment-service/src/payment/infrastructure/otp-fingerprint.adapter';
import { PaymentOtpTransitionService } from '../../apps/payment-service/src/payment/application/commands/shared/payment-otp-transition.service';
import { SagaCommandDispatcher } from '../../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { PostgresSagaReplyUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-saga-reply.unit-of-work';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  sagaCommandEnvelopeSchema,
  sagaReplyEnvelopeSchema,
  type SagaCommandEnvelope,
} from '@ibanking/contracts';
import {
  InboxPayloadConflictError,
  OutboxRetentionPruner,
  runPoolTransaction,
  runSqlMigrations,
} from '@ibanking/runtime';
import { PostgresAccountRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.repository';
import { PostgresCustomerRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-customer.repository';
import { PostgresAccountUnitOfWork } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.unit-of-work';
import { PostgresAccountSettlementUnitOfWork } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-settlement.unit-of-work';
import { ScryptPasswordHasher } from '../../apps/account-service/src/account/infrastructure/security/scrypt-password-hasher';
import { ProcessAccountSagaCommandHandler } from '../../apps/account-service/src/account/application/commands/process-account-saga-command/process-account-saga-command.handler';
import { AccountCommandConsumer } from '../../apps/account-service/src/account/infrastructure/messaging/account-command.consumer';
import { Account } from '../../apps/account-service/src/account/domain/account.entity';
import { Customer } from '../../apps/account-service/src/account/domain/customer.entity';
import {
  Payment,
  PaymentSaga,
  StaleWorkerError,
} from '../../apps/payment-service/src/payment/domain';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresVerifyOperationRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-verify-operation.repository';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresObligationGuardRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository';
import { PostgresConsumerInboxRepository as PostgresPaymentInboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-consumer-inbox.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { ProcessSagaReplyHandler } from '../../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import { ProcessVerificationEventHandler } from '../../apps/payment-service/src/payment/application/commands/process-verification-event/process-verification-event.handler';
import { PaymentSagaReplyConsumer } from '../../apps/payment-service/src/payment/infrastructure/messaging/payment-saga-reply.consumer';
import { VerificationEventConsumer } from '../../apps/payment-service/src/payment/presentation/messaging/verification-event.consumer';
import { VerifyOtpCommand } from '../../apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.command';
import { VerifyOtpHandler } from '../../apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.handler';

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

  it('VER-KFK-01(a) & (b): replays cached insufficient-funds reply after an earlier hold is released', async () => {
    const customerRepo = new PostgresCustomerRepository(accountPool);
    const accountRepo = new PostgresAccountRepository(accountPool);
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
          postedBalanceVnd: 5_000_000n,
        }),
        client,
      );
    });

    const consumer = new AccountCommandConsumer(
      new ProcessAccountSagaCommandHandler(
        new PostgresAccountSettlementUnitOfWork(accountPool),
        randomUUID,
        () => new Date(),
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
        amountVnd: '3000000',
        ttlSeconds: 900,
      },
    };

    expect(sagaCommandEnvelopeSchema.safeParse(command).success).toBe(true);

    const earlierPaymentId = randomUUID();
    await expect(
      consumer.handleCommand(
        {
          ...command,
          commandId: randomUUID(),
          correlationId: earlierPaymentId,
          sagaId: earlierPaymentId,
          payload: { accountId, paymentId: earlierPaymentId, amountVnd: '4000000' },
        },
        accountId,
      ),
    ).resolves.toMatchObject({ status: 'SUCCESS' });

    const reply1 = await consumer.handleCommand(command, accountId);
    expect(sagaReplyEnvelopeSchema.safeParse(reply1).success).toBe(true);
    expect(reply1.status).toBe('FAILED');
    expect(reply1.code).toBe('INSUFFICIENT_FUNDS');

    await expect(
      consumer.handleCommand(
        {
          ...command,
          commandId: randomUUID(),
          correlationId: earlierPaymentId,
          sagaId: earlierPaymentId,
          sagaStep: 'RELEASE',
          commandType: 'account.command.release-funds.v1',
          payload: { paymentId: earlierPaymentId, reason: 'UNIVERSITY_DECLINED' },
        },
        accountId,
      ),
    ).resolves.toMatchObject({ status: 'SUCCESS' });

    // 3. Redeliver exact same commandId after balance top-up:
    // Must replay cached FAILED reply with original replyId and leave reserved_vnd === 0!
    const reply2 = await consumer.handleCommand(command, accountId);
    expect(reply2.replyId).toBe(reply1.replyId);
    expect(reply2.status).toBe('FAILED');
    expect(reply2.code).toBe('INSUFFICIENT_FUNDS');

    const accountAfterReplay = await runPoolTransaction(accountPool, (client) =>
      accountRepo.findByIdForUpdate(accountId, client),
    );
    expect(accountAfterReplay?.postedBalanceVnd).toBe(5_000_000n);
    expect(accountAfterReplay?.reservedVnd).toBe(0n);

    // 4. Redeliver same commandId with altered amountVnd -> throws InboxPayloadConflictError
    const conflictingCommand: SagaCommandEnvelope = {
      ...command,
      payload: {
        ...command.payload,
        amountVnd: '500000',
      },
    };
    await expect(consumer.handleCommand(conflictingCommand, accountId)).rejects.toThrow(
      InboxPayloadConflictError,
    );
  });

  it('VER-WKR-01 & VER-KFK-01(c): persists active_command_id with 15s command timeout, drops stale commandId replies, and fences stale worker leases', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const outboxRepo = new PostgresPaymentOutboxRepository();
    const guardRepo = new PostgresObligationGuardRepository(paymentPool);
    const uow = new PostgresPaymentUnitOfWork(paymentPool);
    const dispatcher = new SagaCommandDispatcher(outboxRepo, encodeSagaCommand);
    const replyConsumer = new PaymentSagaReplyConsumer(
      new ProcessSagaReplyHandler(
        new PostgresSagaReplyUnitOfWork(uow, paymentRepo, sagaRepo, guardRepo, outboxRepo),
        { inquire: async () => null },
        'test-bank',
        900,
        (id, body) => submissionFingerprint('test-bank', id, body),
        encodeSagaCommand,
      ),
    );

    const paymentId = randomUUID();
    const payerId = randomUUID();
    const accountId = randomUUID();
    const obligationId = randomUUID();

    const payment = Payment.create({
      createdAt: new Date(),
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
      now: new Date(),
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
      saga.transitionTo('AWAITING_RESERVE_REPLY', undefined, new Date());
      dispatchedCommandId = await dispatcher.dispatch(
        payment,
        saga,
        { step: 'RESERVE', ttlSeconds: 900 },
        new Date(),
        client,
      );
      await sagaRepo.update(saga, client);
    });

    // Reload from PostgreSQL: active_command_id must equal dispatchedCommandId and next_attempt_at must be > now (no 0ms re-claim!)
    const dbSaga = await sagaRepo.findById(paymentId);
    expect(dbSaga?.activeCommandId).toBe(dispatchedCommandId);
    expect(dbSaga?.commandDispatchedAt).not.toBeNull();
    expect(dbSaga!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 5_000);

    // Send a stale reply with mismatched commandId -> must be dropped without transitioning saga
    await replyConsumer.handleReply(
      sagaReplyEnvelopeSchema.parse({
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
          reservationId: paymentId,
          resultingAvailableVnd: '8000000',
        },
      }),
      { key: paymentId, topic: 'banking.account.replies.v1' },
    );

    const afterStaleReply = await sagaRepo.findById(paymentId);
    expect(afterStaleReply?.currentStep).toBe('AWAITING_RESERVE_REPLY');

    // Now test stale worker fencing: Worker 1 and Worker 2 load the same saga version
    const worker1Copy = await sagaRepo.findById(paymentId);
    const worker2Copy = await sagaRepo.findById(paymentId);
    expect(worker1Copy).not.toBeNull();
    expect(worker2Copy).not.toBeNull();

    worker2Copy!.transitionTo('DISPATCH_UNIVERSITY', { reserved: true }, new Date());
    await uow.transaction((client) => sagaRepo.update(worker2Copy!, client));

    worker1Copy!.scheduleRetry(3000, new Date());
    await expect(
      uow.transaction((client) => sagaRepo.update(worker1Copy!, client)),
    ).rejects.toThrow(StaleWorkerError);
  });

  it('VER-PC-01(b) & (c): converges cleanly on both Async-Wins and Sync-Wins OTP verification races with exact count 1 otp-verified.v1 event', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const opsRepo = new PostgresVerifyOperationRepository(paymentPool, 10000);
    const outboxRepo = new PostgresPaymentOutboxRepository();
    const inboxRepo = new PostgresPaymentInboxRepository(paymentPool);
    const uow = new PostgresPaymentUnitOfWork(paymentPool);

    const mockVerificationClient = {
      createChallenge: vi.fn(),
      verifyChallenge: vi.fn(),
    };
    const wake = { notifyRunnable: vi.fn() };
    const transitions = new PaymentOtpTransitionService(
      paymentRepo,
      sagaRepo,
      outboxRepo,
      () => new Date(),
    );
    const asyncConsumer = new VerificationEventConsumer(
      new ProcessVerificationEventHandler(transitions, uow, inboxRepo, wake),
    );
    const syncHandler = new VerifyOtpHandler(
      paymentRepo,
      opsRepo,
      uow,
      mockVerificationClient,
      new HmacOtpFingerprint('local-dev-otp-hmac-key-must-be-at-least-32-chars'),
      transitions,
      wake,
    );
    // Case 1: Async-Wins Race (VerificationEventConsumer commits PENDING_OTP -> PROCESSING while VerifyOtpHandler is awaiting verifyChallenge)
    const paymentIdAsync = randomUUID();
    const payerIdAsync = randomUUID();
    const paymentAsync = Payment.create({
      createdAt: new Date(),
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
      now: new Date(),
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
        result: 'VERIFIED',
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

    expect((await sagaRepo.findById(paymentIdAsync))?.status).toBe('RUNNING');
    expect((await paymentRepo.findById(paymentIdAsync))?.status).toBe('PROCESSING');
    expect(wake.notifyRunnable).toHaveBeenCalledTimes(1);
    // Case 2: Sync-Wins Race (VerifyOtpHandler commits first, then VerificationEventConsumer arrives)
    const paymentIdSync = randomUUID();
    const payerIdSync = randomUUID();
    const paymentSync = Payment.create({
      createdAt: new Date(),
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
      now: new Date(),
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
      result: 'VERIFIED',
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
    expect((await sagaRepo.findById(paymentIdSync))?.status).toBe('RUNNING');
    expect((await paymentRepo.findById(paymentIdSync))?.status).toBe('PROCESSING');
    expect(wake.notifyRunnable).toHaveBeenCalledTimes(2);
    const retry = {
      payerId: payerIdSync,
      paymentId: paymentIdSync,
      key: ' race-key-sync ',
      otp: ' 654321 ',
    };
    await expect(syncHandler.execute(new VerifyOtpCommand(retry))).resolves.toEqual(syncRes2);
    await expect(
      syncHandler.execute(new VerifyOtpCommand({ ...retry, otp: '000000' })),
    ).resolves.toEqual({ error: 'IDEMPOTENCY_KEY_CONFLICT' });
    expect(mockVerificationClient.verifyChallenge).toHaveBeenCalledTimes(2);
  });

  it('rolls back inbox and authorization on missing saga and outbox failure, then serializes concurrent redelivery', async () => {
    const payments = new PostgresPaymentRepository(paymentPool);
    const sagas = new PostgresPaymentSagaRepository(paymentPool);
    const outbox = new PostgresPaymentOutboxRepository();
    const uow = new PostgresPaymentUnitOfWork(paymentPool);
    const wake = { notifyRunnable: vi.fn() };
    const handler = new ProcessVerificationEventHandler(
      new PaymentOtpTransitionService(payments, sagas, outbox, () => new Date()),
      uow,
      new PostgresPaymentInboxRepository(paymentPool),
      wake,
    );
    const consumer = new VerificationEventConsumer(handler);
    const paymentId = randomUUID(),
      payerId = randomUUID();
    const payment = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId,
      accountId: randomUUID(),
      studentId: 'SV-303',
      obligationId: randomUUID(),
      obligationVersion: 'v1',
      amountVnd: 1500000n,
      termsVersion: '2026-v1',
      recipientEmail: 'retry@example.com',
    });
    await uow.transaction((tx) => payments.save(payment, tx));
    const event = {
      eventId: randomUUID(),
      schemaVersion: 1,
      eventType: 'banking.verification.otp-verified.v1',
      occurredAtUs: '2026-11-22T00:00:00.000000Z',
      payload: { paymentId, payerId },
    } as const;
    const receipts = async () =>
      (await paymentPool.query('SELECT 1 FROM consumer_inbox WHERE event_id=$1', [event.eventId]))
        .rowCount;
    const events = async () =>
      (
        await paymentPool.query('SELECT 1 FROM payment_outbox_events WHERE aggregate_id=$1', [
          paymentId,
        ])
      ).rowCount;
    await consumer.handleEvent({
      ...event,
      eventId: randomUUID(),
      payload: { paymentId, payerId: randomUUID() },
    });
    expect((await payments.findById(paymentId))?.status).toBe('PENDING_OTP');
    await expect(consumer.handleEvent(event)).rejects.toThrow('Missing saga');
    expect(await receipts()).toBe(0);
    const saga = PaymentSaga.create({
      now: new Date(),
      id: paymentId,
      payload: {},
      initialStep: 'REVALIDATE',
      initialStatus: 'AWAITING_OTP',
    });
    await uow.transaction((tx) => sagas.save(saga, tx));
    const append = outbox.append.bind(outbox);
    vi.spyOn(outbox, 'append').mockImplementationOnce(async (data, tx) => {
      await append(data, tx);
      throw new Error('interrupted after outbox');
    });
    await expect(consumer.handleEvent(event)).rejects.toThrow('interrupted after outbox');
    expect(await receipts()).toBe(0);
    expect(await events()).toBe(0);
    expect((await payments.findById(paymentId))?.status).toBe('PENDING_OTP');
    expect((await sagas.findById(paymentId))?.status).toBe('AWAITING_OTP');
    expect(wake.notifyRunnable).not.toHaveBeenCalled();
    await Promise.all([
      consumer.handleEvent(event),
      consumer.handleEvent(event),
      consumer.handleEvent({ ...event, eventId: randomUUID() }),
    ]);
    expect(await receipts()).toBe(1);
    expect(await events()).toBe(1);
    expect((await payments.findById(paymentId))?.status).toBe('PROCESSING');
    expect((await sagas.findById(paymentId))?.status).toBe('RUNNING');
    expect(wake.notifyRunnable).toHaveBeenCalledExactlyOnceWith('general', paymentId);
  });

  it('VER-CDC-01: enforces Debezium insert-only outbox schema, heartbeat table, and advisory-locked OutboxRetentionPruner', async () => {
    const idAged = randomUUID();
    const idRecent = randomUUID();

    // Verify debezium_heartbeat exists and polling relay columns were removed
    const hbRes = await paymentPool.query<{ id: number }>(
      `SELECT id FROM debezium_heartbeat WHERE id = 1`,
    );
    expect(hbRes.rows).toHaveLength(1);

    const legacyColRes = await paymentPool.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_name = 'payment_outbox_events'
         AND column_name IN ('published_at', 'relay_attempts', 'next_attempt_at', 'quarantined_at')`,
    );
    expect(legacyColRes.rows).toHaveLength(0);

    await paymentPool.query(
      `INSERT INTO payment_outbox_events (
         id, aggregate_type, aggregate_id, aggregate_version, payer_id, event_type,
         payload, topic, partition_key, occurred_at
       ) VALUES
         ($1::uuid, 'Payment', $1::uuid, 1, $1::uuid, 'evt.aged', '{"seq":1}'::jsonb, 'banking.payment.events.v1', $1::text, clock_timestamp() - interval '48 hours'),
         ($2::uuid, 'Payment', $2::uuid, 1, $2::uuid, 'evt.recent', '{"seq":2}'::jsonb, 'banking.payment.events.v1', $2::text, clock_timestamp())`,
      [idAged, idRecent],
    );

    const pruner = new OutboxRetentionPruner({
      pool: paymentPool,
      tableName: 'payment_outbox_events',
      retentionHours: 24,
      batchSize: 100,
    });

    try {
      const deleted = await pruner.pruneOnce();
      expect(deleted).toBeGreaterThanOrEqual(1);

      const remaining = await paymentPool.query<{ id: string }>(
        `SELECT id FROM payment_outbox_events WHERE id = ANY($1::uuid[])`,
        [[idAged, idRecent]],
      );
      expect(remaining.rows.map((r) => r.id)).toEqual([idRecent]);
    } finally {
      await pruner.stop();
      await paymentPool.query(`DELETE FROM payment_outbox_events WHERE id = ANY($1::uuid[])`, [
        [idAged, idRecent],
      ]);
    }
  });
});
