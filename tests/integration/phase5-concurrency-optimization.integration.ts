import { randomUUID as settlementId } from 'node:crypto';
import { accountSettlementFixture } from '../support/account-settlement-fixture';
import { completeFixturePayment } from '../support/university-evidence-fixture';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VerifyChallengeResult, ClaimOtpDeliveryResult } from '@ibanking/contracts';
import {
  createRedisClient,
  quitRedisClient,
  runPoolTransaction,
  runSqlMigrations,
  type RedisClient,
} from '@ibanking/runtime';
import { CreateCustomerAccountHandler } from '../../apps/account-service/src/account/application/commands/create-customer-account/create-customer-account.handler';
import { DeleteCustomerAccountHandler } from '../../apps/account-service/src/account/application/commands/delete-customer-account/delete-customer-account.handler';
import { ReserveFundsHandler } from '../../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { UpdateCustomerAccountHandler } from '../../apps/account-service/src/account/application/commands/update-customer-account/update-customer-account.handler';
import { PostgresAccountOperationRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-outbox.repository';
import { PostgresAccountRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.repository';
import { PostgresAccountUnitOfWork } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.unit-of-work';
import { PostgresCustomerRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-customer.repository';
import { ScryptPasswordHasher } from '../../apps/account-service/src/account/infrastructure/security/scrypt-password-hasher';
import { Payment, PaymentSaga } from '../../apps/payment-service/src/payment/domain';
import { InitiatePaymentCommand } from '../../apps/payment-service/src/payment/application/commands/initiate-payment/initiate-payment.command';
import { InitiatePaymentHandler } from '../../apps/payment-service/src/payment/application/commands/initiate-payment/initiate-payment.handler';
import { PostgresObligationGuardRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository';
import { PostgresPaymentOperationsRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-operations.repository';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import {
  ChallengeAlreadyFinalizedError,
  CreateChallengeHandler,
} from '../../apps/verification-service/src/verification/application/commands/create-challenge.handler';
import { ClaimOtpDeliveryHandler } from '../../apps/verification-service/src/verification/application/commands/claim-otp-delivery.handler';
import { VerifyChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/verify-challenge.handler';
import { PostgresVerificationEvidenceRepository } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification-evidence.repository';
import type { VerificationUnitOfWorkPort } from '../../apps/verification-service/src/verification/application/ports/verification-unit-of-work.port';
import { PostgresVerificationUnitOfWork } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification.unit-of-work';
import {
  otpDeliveryKey,
  RedisOtpChallengeAdapter,
} from '../../apps/verification-service/src/verification/infrastructure/redis/redis-otp-challenge.adapter';
import { EmailDelivery } from '../../apps/notification-service/src/notification/domain/entities/email-delivery.entity';
import { ProcessEmailJobHandler } from '../../apps/notification-service/src/notification/application/commands/process-email-job/process-email-job.handler';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);
const REDIS_HOST = process.env.REDIS_TEST_HOST ?? '127.0.0.1';
const REDIS_PORT = Number(process.env.REDIS_PORT ?? 6379);
const REDIS_VERIFICATION_PASSWORD =
  process.env.REDIS_VERIFICATION_PASSWORD ?? 'dev_redis_verification_only';
const REDIS_VERIFICATION_URL = `redis://verification_svc:${encodeURIComponent(REDIS_VERIFICATION_PASSWORD)}@${REDIS_HOST}:${REDIS_PORT}`;

const ACCOUNT_DB_URL = `postgresql://account_user:account_password@${PG_HOST}:${PG_PORT}/account_db`;
const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;
const VERIFICATION_DB_URL = `postgresql://verification_user:verification_password@${PG_HOST}:${PG_PORT}/verification_db`;

describe('Phase 5 Real PostgreSQL Concurrency Control & Optimization Suite', () => {
  let accountPool: Pool;
  let paymentPool: Pool;
  let verificationPool: Pool;
  let verificationRedis: RedisClient;

  beforeAll(async () => {
    accountPool = new Pool({ connectionString: ACCOUNT_DB_URL, max: 20 });
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 20 });
    verificationPool = new Pool({ connectionString: VERIFICATION_DB_URL, max: 20 });
    verificationRedis = createRedisClient({
      url: REDIS_VERIFICATION_URL,
      label: 'Phase5VerificationTest',
    });

    await Promise.all([
      runSqlMigrations(accountPool, 'apps/account-service/migrations'),
      runSqlMigrations(
        paymentPool,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(
        verificationPool,
        'apps/verification-service/src/verification/infrastructure/persistence/migrations',
      ),
    ]);
  });

  afterAll(async () => {
    await Promise.allSettled([
      accountPool?.end(),
      paymentPool?.end(),
      verificationPool?.end(),
      quitRedisClient(verificationRedis, undefined, 'Phase5VerificationTest'),
    ]);
  });

  it('Account: serializes registration, profile updates, and fixture deletion without deadlock or 23505', async () => {
    const uow = new PostgresAccountUnitOfWork(accountPool);
    const customers = new PostgresCustomerRepository(accountPool);
    const accounts = new PostgresAccountRepository(accountPool);
    const ops = new PostgresAccountOperationRepository();
    const outbox = new PostgresAccountOutboxRepository();
    const hasher = new ScryptPasswordHasher();

    const createHandler = new CreateCustomerAccountHandler(
      uow,
      customers,
      accounts,
      hasher,
      outbox,
    );
    const updateHandler = new UpdateCustomerAccountHandler(uow, customers, accounts, outbox, ops);
    const fixtureAdmin = process.env.PG_TEST_FIXTURE_ADMIN === 'true';
    const deleteHandler = new DeleteCustomerAccountHandler(uow, customers, fixtureAdmin);

    const username = `conc_user_${randomUUID().slice(0, 8)}`;
    const regResults = await Promise.all(
      Array.from({ length: 6 }, () =>
        createHandler.execute({
          username,
          password: 'Password123!',
          fullName: 'Concurrent User',
          phone: '0901234567',
          email: `${username}@example.com`,
          postedBalanceVnd: 5_000_000n,
        }),
      ),
    );

    const created = regResults.filter((r) => r.kind === 'created');
    const taken = regResults.filter((r) => r.kind === 'username_taken');
    expect(created).toHaveLength(1);
    expect(taken).toHaveLength(5);

    const customerId = created[0]!.kind === 'created' ? created[0]!.account.customerId : '';
    expect(customerId).toBeTruthy();

    // Profile edits must serialize via customers -> accounts FOR UPDATE without lost updates.
    const [updA, updB] = await Promise.all([
      updateHandler.execute({
        customerId,
        fullName: 'Updated Name',
      }),
      updateHandler.execute({
        customerId,
        email: 'updated@example.com',
      }),
    ]);
    expect(updA.kind).toBe('updated');
    expect(updB.kind).toBe('updated');
    const latestCustomer = await customers.findById(customerId);
    expect(latestCustomer?.fullName).toBe('Updated Name');
    expect(latestCustomer?.email).toBe('updated@example.com');

    await expect(
      updateHandler.execute({ customerId, postedBalanceVnd: 6_000_000n }),
    ).resolves.toEqual({
      kind: 'fixture_only',
    });

    // The disposable fixture explicitly permits deletion of a fresh, financially unused account.
    const outcomes = await Promise.all([
      updateHandler.execute({
        customerId,
        fullName: 'Race Name',
      }),
      deleteHandler.execute({ customerId }),
    ]);

    expect(outcomes[1].kind).toBe(fixtureAdmin ? 'deleted' : 'fixture_only');
    if (fixtureAdmin) expect(await customers.findById(customerId)).toBeNull();
  });

  it('Account ReserveFunds: prevents duplicate/cross-account paymentId conflict and false INSUFFICIENT_FUNDS under exhaustion', async () => {
    const uow = new PostgresAccountUnitOfWork(accountPool);
    const customers = new PostgresCustomerRepository(accountPool);
    const accounts = new PostgresAccountRepository(accountPool);
    const ops = new PostgresAccountOperationRepository();
    const outbox = new PostgresAccountOutboxRepository();
    const hasher = new ScryptPasswordHasher();

    const createHandler = new CreateCustomerAccountHandler(
      uow,
      customers,
      accounts,
      hasher,
      outbox,
    );
    const reserveHandler = new ReserveFundsHandler(
      accountSettlementFixture(uow, accounts, ops, outbox),
      settlementId,
      () => new Date(),
    );

    const accA = await createHandler.execute({
      username: `res_a_${randomUUID().slice(0, 8)}`,
      password: 'Password123!',
      fullName: 'Account A',
      phone: '0901111111',
      email: 'a@example.com',
      postedBalanceVnd: 2_000_000n,
    });
    const accB = await createHandler.execute({
      username: `res_b_${randomUUID().slice(0, 8)}`,
      password: 'Password123!',
      fullName: 'Account B',
      phone: '0902222222',
      email: 'b@example.com',
      postedBalanceVnd: 2_000_000n,
    });
    if (accA.kind !== 'created' || accB.kind !== 'created') {
      throw new Error('Failed to seed test accounts');
    }

    const accAId = accA.account.accountId;
    const accBId = accB.account.accountId;

    // 1. Cross-account same-paymentId race -> 1 SUCCESS, 1 CONFLICT (zero 23505 error)
    const sharedPaymentId = randomUUID();
    const crossResults = await Promise.all([
      reserveHandler.execute({
        accountId: accAId,
        paymentId: sharedPaymentId,
        amountVnd: 1_500_000n,
      }),
      reserveHandler.execute({
        accountId: accBId,
        paymentId: sharedPaymentId,
        amountVnd: 1_500_000n,
      }),
    ]);
    expect(crossResults.filter((r) => r.result === 'SUCCESS')).toHaveLength(1);
    expect(crossResults.filter((r) => r.result === 'CONFLICT')).toHaveLength(1);

    // 2. Concurrent same-account duplicate replays after balance reaches low watermark must return ALREADY_RESERVED (never false INSUFFICIENT_FUNDS)
    const pReplay = randomUUID();
    const first = await reserveHandler.execute({
      accountId: accBId,
      paymentId: pReplay,
      amountVnd: 1_500_000n,
    });
    if (first.result === 'SUCCESS') {
      // Fill remaining balance on B then replay pReplay concurrently
      await Promise.all(
        Array.from({ length: 4 }, () =>
          reserveHandler.execute({
            accountId: accBId,
            paymentId: randomUUID(),
            amountVnd: 500_000n,
          }),
        ),
      );
      const replays = await Promise.all(
        Array.from({ length: 6 }, () =>
          reserveHandler.execute({
            accountId: accBId,
            paymentId: pReplay,
            amountVnd: 1_500_000n,
          }),
        ),
      );
      expect(replays.every((r) => r.result === 'ALREADY_RESERVED')).toBe(true);
    }

    // Verify reserved_vnd == sum(ACTIVE fund_reservations) on both accounts
    for (const accId of [accAId, accBId]) {
      const check = await accountPool.query<{
        reserved_vnd: string;
        posted_balance_vnd: string;
        active_sum: string;
      }>(
        `SELECT a.reserved_vnd::text, a.posted_balance_vnd::text,
                COALESCE((SELECT SUM(r.amount_vnd)::text FROM fund_reservations r WHERE r.account_id = a.id AND r.status = 'ACTIVE'), '0') AS active_sum
         FROM accounts a WHERE a.id = $1`,
        [accId],
      );
      expect(check.rows[0]!.reserved_vnd).toBe(check.rows[0]!.active_sum);
      expect(BigInt(check.rows[0]!.reserved_vnd) <= BigInt(check.rows[0]!.posted_balance_vnd)).toBe(
        true,
      );
    }
  });

  it('ObligationGuard: blocks concurrent claim under READ COMMITTED when P1 commits SUCCEEDED', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const guardRepo = new PostgresObligationGuardRepository(paymentPool);

    const obligationId = randomUUID();
    const payment1 = Payment.create({
      id: randomUUID(),
      payerId: randomUUID(),
      accountId: randomUUID(),
      obligationId,
      obligationVersion: 'v1',
      studentId: 'SV-GUARD',
      amountVnd: 1_000_000n,
      termsVersion: '2026.1',
      recipientEmail: 'guard@example.com',
    });
    payment1.markProcessing();
    await runPoolTransaction(paymentPool, async (tx) => {
      await paymentRepo.save(payment1, tx);
      await guardRepo.claim(obligationId, payment1.id, tx);
    });

    // TX1 holds payment row & transitions SUCCEEDED while keeping obligation_guards intact
    const tx1Client = await paymentPool.connect();
    const tx2Client = await paymentPool.connect();
    try {
      await tx1Client.query('BEGIN');
      const lockedP1 = await paymentRepo.findByIdForUpdate(payment1.id, tx1Client);
      completeFixturePayment(lockedP1!);
      await paymentRepo.update(lockedP1!, tx1Client);

      await tx2Client.query('BEGIN');
      const p2ClaimPromise = guardRepo.claim(obligationId, randomUUID(), tx2Client);
      await tx1Client.query('COMMIT');
      const p2Claimed = await p2ClaimPromise;
      await tx2Client.query('COMMIT');

      expect(p2Claimed).toBe(false);
    } finally {
      await tx1Client.query('ROLLBACK').catch(() => {});
      await tx2Client.query('ROLLBACK').catch(() => {});
      tx1Client.release();
      tx2Client.release();
    }
  });

  it('PaymentSaga CTE claimNextRunnable & tryClaimById: zero duplicate claims across concurrent workers + InitiatePayment two-phase idempotency', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const guardRepo = new PostgresObligationGuardRepository(paymentPool);
    const opsRepo = new PostgresPaymentOperationsRepository(paymentPool);
    const outboxRepo = new PostgresPaymentOutboxRepository();
    const uow = new PostgresPaymentUnitOfWork(paymentPool);

    // 1. Seed 16 runnable sagas with step history and race 8 workers
    const seededIds: string[] = [];
    for (let i = 0; i < 16; i++) {
      const id = randomUUID();
      seededIds.push(id);
      const p = Payment.create({
        id,
        payerId: randomUUID(),
        accountId: randomUUID(),
        obligationId: randomUUID(),
        obligationVersion: 'v1',
        studentId: `SV-${i}`,
        amountVnd: 500_000n,
        termsVersion: '2026.1',
        recipientEmail: 'cte@example.com',
      });
      p.markProcessing();
      const s = PaymentSaga.create({ id, payload: { step: i }, initialStep: 'REVALIDATE' });
      s.transitionTo('DISPATCH_UNIVERSITY', { reserved: true }, new Date(Date.now() - 5000));
      await uow.transaction(async (tx) => {
        await paymentRepo.save(p, tx);
        await sagaRepo.save(s, tx);
      });
    }

    const claimedIds: string[] = [];
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const workerToken = randomUUID();
        while (true) {
          const claimed = await sagaRepo.claimNextRunnable(workerToken, 30_000);
          if (!claimed) break;
          if (seededIds.includes(claimed.id)) {
            claimedIds.push(claimed.id);
            expect(claimed.stepHistory.length).toBeGreaterThanOrEqual(1);
            expect(claimed.heldClaimToken).toBe(workerToken);
          }
        }
      }),
    );

    expect(claimedIds).toHaveLength(16);
    expect(new Set(claimedIds).size).toBe(16);
    await paymentPool.query(`DELETE FROM payments WHERE id = ANY($1::uuid[])`, [seededIds]);

    // 2. Concurrent InitiatePaymentHandler with same Idempotency-Key -> exactly 1 Payment row created
    const payerId = randomUUID();
    const invoiceId = randomUUID();
    const initHandler = new InitiatePaymentHandler(
      paymentRepo,
      guardRepo,
      sagaRepo,
      opsRepo,
      outboxRepo,
      uow,
      {
        getWallet: vi.fn(async () => ({
          account_id: randomUUID(),
          posted_balance_vnd: '10000000',
          reserved_vnd: '0',
          available_balance_vnd: '10000000',
          customer_email: 'init@example.com',
          customer_full_name: 'Init User',
        })),
        reserveFunds: vi.fn(),
        captureReservation: vi.fn(),
        releaseReservation: vi.fn(),
        getReservation: vi.fn(),
      },
      {
        createChallenge: vi.fn(async () => ({
          challenge_id: randomUUID(),
          expires_at_iso: new Date(Date.now() + 300_000).toISOString(),
          ttl_seconds: 300,
        })),
        verifyChallenge: vi.fn(),
      },
      {
        lookupObligation: vi.fn(async () => ({
          kind: 'found' as const,
          obligation: {
            obligationId: invoiceId,
            studentId: 'SV-INIT',
            amountVnd: 1_000_000n,
            version: '1',
            status: 'OPEN' as const,
          },
        })),
      },
      '2026.1',
    );

    const idemKey = `key-${randomUUID()}`;
    const cmd = new InitiatePaymentCommand({
      payerId,
      key: idemKey,
      invoiceId,
      studentId: 'SV-INIT',
      termsVersion: '2026.1',
    });
    const concurrentInit = await Promise.all(
      Array.from({ length: 6 }, () => initHandler.execute(cmd)),
    );
    const persistedCount = await paymentPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM payments WHERE payer_id = $1 AND obligation_id = $2`,
      [payerId, invoiceId],
    );
    expect(Number(persistedCount.rows[0]!.count)).toBe(1);
    const replay = await initHandler.execute(cmd);
    expect('paymentId' in replay).toBe(true);
    expect(concurrentInit.some((r) => 'paymentId' in r)).toBe(true);
  });

  it('Verification: Redis Lua handles concurrent CreateChallenge idempotently and VerifyChallenge replays safely under concurrency + durable lock fencing', async () => {
    const store = new RedisOtpChallengeAdapter(verificationRedis);
    const evidenceRepo = new PostgresVerificationEvidenceRepository(verificationPool);
    const uow = new PostgresVerificationUnitOfWork(verificationPool);
    const otpKey = 'phase5-verification-test-secret-32chars!';
    const createHandler = new CreateChallengeHandler(store, evidenceRepo, uow, otpKey, 300, 3);
    const verifyHandler = new VerifyChallengeHandler(store, evidenceRepo, uow, otpKey, 3);

    const paymentId = randomUUID();
    const payerId = randomUUID();

    // Concurrent CreateChallenge for same new payment_id -> converges cleanly on single challengeId
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        createHandler.execute({
          paymentId,
          payerId,
          recipientEmail: 'otp@example.com',
          amountVnd: 1_000_000n,
        }),
      ),
    );
    expect(new Set(results.map((r) => r.challengeId)).size).toBe(1);

    // Trigger 3 wrong attempts -> LOCKED in PG, then verify CreateChallenge refuses resurrection
    for (let i = 0; i < 3; i++) {
      await verifyHandler.execute({ paymentId, otpCode: '999999' });
    }
    await expect(
      createHandler.execute({
        paymentId,
        payerId,
        recipientEmail: 'otp@example.com',
        amountVnd: 1_000_000n,
      }),
    ).rejects.toThrow(ChallengeAlreadyFinalizedError);

    // Concurrent valid VerifyChallenge -> both winner & waiting duplicate return SUCCESS
    const validPaymentId = randomUUID();
    await createHandler.execute({
      paymentId: validPaymentId,
      payerId,
      recipientEmail: 'otp2@example.com',
      amountVnd: 500_000n,
    });
    const encryptedB64 = await verificationRedis.hget(
      otpDeliveryKey(validPaymentId),
      'encrypted_otp',
    );
    expect(encryptedB64).toBeTruthy();
    const { openOtpEnvelope } = await import('@ibanking/runtime');
    const code = openOtpEnvelope(
      otpKey,
      validPaymentId.toLowerCase(),
      Buffer.from(encryptedB64!, 'base64'),
    );

    const vKey = `vkey-${randomUUID()}`;
    const [v1, v2] = await Promise.all([
      verifyHandler.execute({
        paymentId: validPaymentId,
        otpCode: code,
        verifyIdempotencyKey: vKey,
      }),
      verifyHandler.execute({
        paymentId: validPaymentId,
        otpCode: code,
        verifyIdempotencyKey: vKey,
      }),
    ]);
    expect(v1.result).toBe(VerifyChallengeResult.SUCCESS);
    expect(v2.result).toBe(VerifyChallengeResult.SUCCESS);
  });

  it('ClaimOtpDelivery: enforces exclusive lease under concurrency, recovers after crash/SMTP failure on lease expiry, and stops at OTP expiration', async () => {
    const store = new RedisOtpChallengeAdapter(verificationRedis);
    const evidenceRepo = new PostgresVerificationEvidenceRepository(verificationPool);
    const pgUow = new PostgresVerificationUnitOfWork(verificationPool);
    // Keep synthetic ClaimOtpDelivery outbox events local to this test so the background Docker
    // notification-service container does not consume them from Kafka and steal the 10s Redis lease.
    const isolatedUow: VerificationUnitOfWorkPort = {
      execute: (fn) =>
        pgUow.execute(({ evidenceRepo: repo }) =>
          fn({
            evidenceRepo: repo,
            outbox: {
              publishOtpEmailRequested: async () => {},
              publishOtpVerified: async () => {},
              publishOtpFailed: async () => {},
            },
          }),
        ),
    };
    const otpKey = 'phase5-claim-lease-test-secret-32chars!';
    const createHandler = new CreateChallengeHandler(
      store,
      evidenceRepo,
      isolatedUow,
      otpKey,
      300,
      3,
    );
    const claimHandler = new ClaimOtpDeliveryHandler(store, evidenceRepo, otpKey, 120);
    const verifyHandler = new VerifyChallengeHandler(store, evidenceRepo, isolatedUow, otpKey, 3);

    const paymentId = randomUUID();
    const payerId = randomUUID();

    await createHandler.execute({
      paymentId,
      payerId,
      recipientEmail: 'lease@example.com',
      amountVnd: 1_000_000n,
    });

    // 1. Concurrent claims: 8 workers race with active 120ms lease -> exact 1 SUCCESS, 7 NOT_FOUND
    const concurrentClaims = await Promise.all(
      Array.from({ length: 8 }, () => claimHandler.execute({ paymentId, leaseDurationMs: 120 })),
    );
    const winners = concurrentClaims.filter((r) => r.result === ClaimOtpDeliveryResult.SUCCESS);
    const blocked = concurrentClaims.filter((r) => r.result === ClaimOtpDeliveryResult.NOT_FOUND);
    expect(winners).toHaveLength(1);
    expect(blocked).toHaveLength(7);
    const otpCode = winners[0]!.otpCode;
    expect(otpCode).toMatch(/^\d{6}$/);

    // 2. Simulated worker crash / SMTP failure + Notification retry flow:
    // Claim blocked immediately before lease expiry, then succeeds after lease expires.
    const beforeExpiry = await claimHandler.execute({ paymentId, leaseDurationMs: 100 });
    expect(beforeExpiry.result).toBe(ClaimOtpDeliveryResult.NOT_FOUND);

    await new Promise((resolve) => setTimeout(resolve, 300));

    let currentDelivery: EmailDelivery | null = null;
    const mailSender = {
      sendOtp: vi
        .fn()
        .mockResolvedValueOnce('UNKNOWN' as const)
        .mockRejectedValueOnce(new Error('SMTP connection reset'))
        .mockResolvedValueOnce('ACCEPTED_BY_SMTP' as const),
      sendReceipt: vi.fn(),
    };
    const emailHandler = new ProcessEmailJobHandler(
      {
        executeInTransaction: async (fn) =>
          fn({
            now: async () => new Date(),
            outbox: {
              publishDeliveryRecorded: async () => {},
              publishFailureAction: async () => {},
            },
            deliveries: {
              findByDedupeKey: async () => currentDelivery,
              save: async (d) => {
                currentDelivery = d;
              },
            },
          }),
      },
      mailSender,
      {
        claimOtpDelivery: async (pid) => {
          const out = await claimHandler.execute({ paymentId: pid, leaseDurationMs: 80 });
          if (out.result === ClaimOtpDeliveryResult.SUCCESS) {
            return { kind: 'READY', otpCode: out.otpCode, recipientEmail: out.recipientEmail };
          }
          return {
            kind: out.result === ClaimOtpDeliveryResult.NOT_FOUND ? 'NOT_FOUND' : 'INACTIVE',
          };
        },
      },
    );

    const otpEvent = {
      eventId: randomUUID(),
      schemaVersion: 1 as const,
      aggregateType: 'EmailJob' as const,
      aggregateId: paymentId,
      aggregateVersion: 1,
      payerId,
      payerSeq: '1',
      eventType: 'banking.email.otp-requested.v1' as const,
      occurredAtUs: '2026-11-24T00:00:00.000000Z',
      payload: {
        kind: 'OTP_EMAIL' as const,
        paymentId,
        payerId,
        recipientEmail: 'lease@example.com',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    };

    const retryUnknown = await emailHandler.execute({
      event: otpEvent,
      attempt: 1,
      maxAttempts: 4,
    });
    expect(retryUnknown).toEqual({
      outcome: 'RETRY',

      reason: 'OTP SMTP delivery returned UNKNOWN',
    });
    expect(currentDelivery!.status).toBe('UNKNOWN');

    // Immediate retry before 80ms lease expires must be blocked.
    await expect(claimHandler.execute({ paymentId, leaseDurationMs: 80 })).resolves.toMatchObject({
      result: ClaimOtpDeliveryResult.NOT_FOUND,
    });

    await new Promise((resolve) => setTimeout(resolve, 250));

    const retryThrown = await emailHandler.execute({
      event: otpEvent,
      attempt: 2,
      maxAttempts: 4,
    });
    expect(retryThrown).toEqual({
      outcome: 'RETRY',

      reason: 'OTP SMTP error: SMTP connection reset',
    });
    expect(currentDelivery!.status).toBe('UNKNOWN');

    await new Promise((resolve) => setTimeout(resolve, 250));

    const sentOutcome = await emailHandler.execute({
      event: otpEvent,
      attempt: 3,
      maxAttempts: 4,
    });
    expect(sentOutcome).toEqual({ outcome: 'SENT' });
    expect(currentDelivery!.status).toBe('ACCEPTED_BY_SMTP');
    expect(mailSender.sendOtp).toHaveBeenCalledTimes(3);
    expect(mailSender.sendOtp).toHaveBeenLastCalledWith('lease@example.com', otpCode);

    // 3. Consumption scrubs payload cleanly
    const verified = await verifyHandler.execute({ paymentId, otpCode });
    expect(verified.result).toBe(VerifyChallengeResult.SUCCESS);
    const afterVerify = await claimHandler.execute({ paymentId });
    expect(afterVerify.result).toBe(ClaimOtpDeliveryResult.ALREADY_CONSUMED);

    // 4. Expired challenge refuses reclaim and scrubs ephemeral Redis delivery payload (both Lua expiry & Redis PEXPIRE auto-expiry)
    const expiredPaymentId = randomUUID();
    await createHandler.execute({
      paymentId: expiredPaymentId,
      payerId,
      recipientEmail: 'expired@example.com',
      amountVnd: 1_000_000n,
      ttlSeconds: 30,
    });
    const expiredClaim = await claimHandler.execute({
      paymentId: expiredPaymentId,
      nowMs: Date.now() + 60_000,
    });
    expect(expiredClaim.result).toBe(ClaimOtpDeliveryResult.EXPIRED);
    expect(await verificationRedis.exists(otpDeliveryKey(expiredPaymentId))).toBe(0);

    const ttlExpiredPaymentId = randomUUID();
    await createHandler.execute({
      paymentId: ttlExpiredPaymentId,
      payerId,
      recipientEmail: 'ttlexpired@example.com',
      amountVnd: 1_000_000n,
      ttlSeconds: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(await verificationRedis.exists(otpDeliveryKey(ttlExpiredPaymentId))).toBe(0);
    const ttlExpiredClaim = await claimHandler.execute({ paymentId: ttlExpiredPaymentId });
    expect([ClaimOtpDeliveryResult.EXPIRED, ClaimOtpDeliveryResult.NOT_FOUND]).toContain(
      ttlExpiredClaim.result,
    );
  });
});
