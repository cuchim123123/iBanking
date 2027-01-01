import {
  OtpChallengeIssuance,
  ChallengeAlreadyFinalizedError,
} from '../../apps/verification-service/src/verification/application/commands/shared/otp-challenge-issuance';
import { NodeOtpCryptography } from '../../apps/verification-service/src/verification/infrastructure/crypto/node-otp-cryptography.adapter';
import { randomUUID as settlementId } from 'node:crypto';
import { accountSettlementFixture } from '../support/account-settlement-fixture';
import { completeFixturePayment } from '../support/university-evidence-fixture';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient as AccountPrismaClient } from '@prisma/client-account';
import { PrismaClient as LedgerPrismaClient } from '@prisma/client-ledger';
import { PrismaClient as VerificationPrismaClient } from '@prisma/client-verification';
import { PrismaClient as PaymentPrismaClient } from '@prisma/client-payment';
import {
  createRedisClient,
  quitRedisClient,
  runPoolTransaction,
  runSqlMigrations,
  type RedisClient,
} from '@ibanking/runtime';
import { ReserveFundsHandler } from '../../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../../apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../../apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler';
import { UpdateCustomerAccountHandler } from '../../apps/account-service/src/account/application/commands/update-customer-account/update-customer-account.handler';
import { PostgresAccountRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.repository';
import { PostgresCustomerRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-customer.repository';
import { PostgresAccountOperationRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-outbox.repository';
import { PostgresAccountUnitOfWork } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.unit-of-work';
import { ScryptPasswordHasher } from '../../apps/account-service/src/account/infrastructure/security/scrypt-password-hasher';
import { Account } from '../../apps/account-service/src/account/domain/account.entity';
import { Customer } from '../../apps/account-service/src/account/domain/customer.entity';
import { PostCaptureJournalHandler } from '../../apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import { JournalConflictError } from '../../apps/ledger-service/src/ledger/domain/entities/journal.entity';
import { PostgresLedgerUnitOfWork } from '../../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import { CreateChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/create-challenge/create-challenge.handler';
import { ClaimOtpDeliveryHandler } from '../../apps/verification-service/src/verification/application/commands/claim-otp-delivery/claim-otp-delivery.handler';
import { VerifyChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/verify-challenge/verify-challenge.handler';
import { PostgresVerificationUnitOfWork } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification.unit-of-work';
import {
  otpChallengeKey,
  otpDeliveryKey,
  RedisOtpChallengeAdapter,
} from '../../apps/verification-service/src/verification/infrastructure/redis/redis-otp-challenge.adapter';
import {
  OptimisticConcurrencyError,
  Payment,
} from '../../apps/payment-service/src/payment/domain/payment.entity';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);
const REDIS_HOST = process.env.REDIS_TEST_HOST ?? '127.0.0.1';
const REDIS_PORT = Number(process.env.REDIS_PORT ?? 6379);
const REDIS_VERIFICATION_PASSWORD =
  process.env.REDIS_VERIFICATION_PASSWORD ?? 'dev_redis_verification_only';
const REDIS_VERIFICATION_URL = `redis://verification_svc:${encodeURIComponent(REDIS_VERIFICATION_PASSWORD)}@${REDIS_HOST}:${REDIS_PORT}`;

const ACCOUNT_DB_URL = `postgresql://account_user:account_password@${PG_HOST}:${PG_PORT}/account_db`;
const LEDGER_DB_URL = `postgresql://ledger_user:ledger_password@${PG_HOST}:${PG_PORT}/ledger_db`;
const VERIFICATION_DB_URL = `postgresql://verification_user:verification_password@${PG_HOST}:${PG_PORT}/verification_db`;
const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;

describe('Phase 0 & Phase 1 Real PostgreSQL Integration Suite (VER-PRI-01, VER-CON-01, VER-INV-01)', () => {
  let accountPool: Pool;
  let ledgerPool: Pool;
  let verificationPool: Pool;
  let paymentPool: Pool;
  let verificationRedis: RedisClient;

  let accountPrisma: AccountPrismaClient;
  let ledgerPrisma: LedgerPrismaClient;
  let verificationPrisma: VerificationPrismaClient;
  let paymentPrisma: PaymentPrismaClient;

  beforeAll(async () => {
    accountPool = new Pool({ connectionString: ACCOUNT_DB_URL, max: 10 });
    ledgerPool = new Pool({ connectionString: LEDGER_DB_URL, max: 10 });
    verificationPool = new Pool({ connectionString: VERIFICATION_DB_URL, max: 10 });
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 10 });
    verificationRedis = createRedisClient({
      url: REDIS_VERIFICATION_URL,
      label: 'Phase1VerificationTest',
    });

    await Promise.all([
      runSqlMigrations(accountPool, 'apps/account-service/migrations'),
      runSqlMigrations(
        ledgerPool,
        'apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(
        verificationPool,
        'apps/verification-service/src/verification/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(
        paymentPool,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    ]);

    accountPrisma = new AccountPrismaClient({ datasources: { db: { url: ACCOUNT_DB_URL } } });
    ledgerPrisma = new LedgerPrismaClient({ datasources: { db: { url: LEDGER_DB_URL } } });
    verificationPrisma = new VerificationPrismaClient({
      datasources: { db: { url: VERIFICATION_DB_URL } },
    });
    paymentPrisma = new PaymentPrismaClient({ datasources: { db: { url: PAYMENT_DB_URL } } });

    await Promise.all([
      accountPrisma.$connect(),
      ledgerPrisma.$connect(),
      verificationPrisma.$connect(),
      paymentPrisma.$connect(),
    ]);
  });

  afterAll(async () => {
    await Promise.allSettled([
      accountPrisma?.$disconnect(),
      ledgerPrisma?.$disconnect(),
      verificationPrisma?.$disconnect(),
      paymentPrisma?.$disconnect(),
      accountPool?.end(),
      ledgerPool?.end(),
      verificationPool?.end(),
      paymentPool?.end(),
      quitRedisClient(verificationRedis, undefined, 'Phase1VerificationTest'),
    ]);
  });

  it('VER-PRI-01: tracks versioned schema_migrations and connects all 4 Prisma clients cleanly', async () => {
    const [accMigrations, ledMigrations, verMigrations, payMigrations] = await Promise.all([
      accountPool.query('SELECT name FROM schema_migrations ORDER BY name ASC'),
      ledgerPool.query('SELECT name FROM schema_migrations ORDER BY name ASC'),
      verificationPool.query('SELECT name FROM schema_migrations ORDER BY name ASC'),
      paymentPool.query('SELECT name FROM schema_migrations ORDER BY name ASC'),
    ]);

    expect(accMigrations.rows.map((r) => r.name)).toContain(
      '0002_financial_constraints_and_versions.sql',
    );
    expect(ledMigrations.rows.map((r) => r.name)).toContain(
      '0002_immutability_and_balance_trigger.sql',
    );
    expect(verMigrations.rows.map((r) => r.name)).toContain('0004_drop_ephemeral_otp_tables.sql');
    expect(payMigrations.rows.map((r) => r.name)).toContain('0003_otp_issuance_audit.sql');

    const droppedTables = await verificationPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('otp_challenges', 'otp_delivery_payloads', 'consumer_inbox')`,
    );
    expect(droppedTables.rows).toEqual([]);

    const ledgerSystemCount = await ledgerPrisma.ledgerAccount.count();
    expect(ledgerSystemCount).toBeGreaterThanOrEqual(1);
  });

  it('VER-CON-01 (WS-2 Account): coordinates profile updates and reserves, enforces terminal holds and rejects non-fixture balance edits', async () => {
    const customerRepo = new PostgresCustomerRepository(accountPool);
    const accountRepo = new PostgresAccountRepository(accountPool);
    const operationRepo = new PostgresAccountOperationRepository();
    const outboxRepo = new PostgresAccountOutboxRepository();
    const uow = new PostgresAccountUnitOfWork(accountPool);
    const hasher = new ScryptPasswordHasher();

    const customerId = randomUUID();
    const accountId = randomUUID();
    const username = `user_${customerId.slice(0, 8)}`;

    const passwordHash = await hasher.hashPassword('SecretPass123!');
    await uow.transaction(async (client) => {
      await customerRepo.save(
        Customer.create({
          id: customerId,
          username,
          passwordHash,
          fullName: 'Integration Test User',
          phone: '0901234567',
          email: `${username}@example.com`,
        }),
        client,
      );
      await accountRepo.save(
        Account.create({
          id: accountId,
          customerId,
          accountNumber: `ACC-${customerId.slice(0, 8)}`,
          postedBalanceVnd: 10_000_000n,
        }),
        client,
      );
    });

    const reserveHandler = new ReserveFundsHandler(
      accountSettlementFixture(uow, accountRepo, operationRepo, outboxRepo),
      settlementId,
      () => new Date(),
    );
    const updateCustomerHandler = new UpdateCustomerAccountHandler(
      uow,
      customerRepo,
      accountRepo,
      outboxRepo,
      operationRepo,
    );
    const captureHandler = new CaptureReservationHandler(
      accountSettlementFixture(uow, accountRepo, operationRepo, outboxRepo),
      settlementId,
      () => new Date(),
    );
    const releaseHandler = new ReleaseReservationHandler(
      accountSettlementFixture(uow, accountRepo, operationRepo, outboxRepo),
      settlementId,
      () => new Date(),
    );

    const paymentId1 = randomUUID();
    const paymentId2 = randomUUID();

    const [reserveRes, updateRes] = await Promise.all([
      reserveHandler.execute({
        accountId,
        paymentId: paymentId1,
        amountVnd: 3_000_000n,
        ttlSeconds: 300,
      }),
      updateCustomerHandler.execute({
        customerId,
        fullName: 'Updated Integration Test User',
      }),
    ]);

    expect(reserveRes.result).toBe('SUCCESS');
    expect(updateRes.kind).toBe('updated');

    const dbAccount = await accountPrisma.account.findUniqueOrThrow({ where: { id: accountId } });
    expect(dbAccount.postedBalanceVnd).toBe(10_000_000n);
    expect(dbAccount.reservedVnd).toBe(3_000_000n);

    await expect(
      updateCustomerHandler.execute({
        customerId,
        postedBalanceVnd: 2_000_000n,
      }),
    ).resolves.toEqual({ kind: 'fixture_only' });
    await expect(
      accountPool.query('UPDATE accounts SET posted_balance_vnd = 15000000 WHERE id = $1', [
        accountId,
      ]),
    ).rejects.toThrow(
      /Operation requires a disposable fixture database|Account has protected payment activity/,
    );

    // Capture with mismatched amount returns typed AMOUNT_MISMATCH without mutating balance
    const mismatchCapture = await captureHandler.execute({
      paymentId: paymentId1,
      amountVnd: 9_999_999n,
    });
    expect(mismatchCapture.result).toBe('AMOUNT_MISMATCH');

    // Release paymentId1, then attempt ReserveFunds on same paymentId1 -> ALREADY_RELEASED
    await releaseHandler.execute({
      paymentId: paymentId1,
      reason: 'TEST_RELEASE',
    });
    const replayAfterRelease = await reserveHandler.execute({
      accountId,
      paymentId: paymentId1,
      amountVnd: 3_000_000n,
      ttlSeconds: 300,
    });
    expect(replayAfterRelease.result).toBe('ALREADY_RELEASED');

    // Reserve and capture paymentId2, then attempt ReserveFunds on paymentId2 -> ALREADY_CAPTURED
    await reserveHandler.execute({
      accountId,
      paymentId: paymentId2,
      amountVnd: 4_000_000n,
      ttlSeconds: 300,
    });
    const capRes = await captureHandler.execute({
      paymentId: paymentId2,
      amountVnd: 4_000_000n,
    });
    expect(capRes.result).toBe('SUCCESS');

    const replayAfterCapture = await reserveHandler.execute({
      accountId,
      paymentId: paymentId2,
      amountVnd: 4_000_000n,
      ttlSeconds: 300,
    });
    expect(replayAfterCapture.result).toBe('ALREADY_CAPTURED');
  });

  it('VER-INV-01 (WS-2 Ledger): handles 5 concurrent PostCaptureJournal calls without 23503, rejects conflicting replays, and enforces PG immutability & balance triggers', async () => {
    const uow = new PostgresLedgerUnitOfWork(ledgerPool);
    const handler = new PostCaptureJournalHandler(uow, settlementId, () => new Date());

    const paymentId = randomUUID();
    const payerAccountId = randomUUID();

    // 5 concurrent calls for the same paymentId
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        handler.execute({
          paymentId,
          payerAccountId,
          amountVnd: 2_500_000n,
        }),
      ),
    );

    const journalIds = new Set(results.map((r) => r.journalId));
    expect(journalIds.size).toBe(1);

    const entryCount = await ledgerPrisma.journalEntry.count({
      where: { journalId: results[0]!.journalId },
    });
    expect(entryCount).toBe(2);

    // Replay with conflicting amountVnd throws JournalConflictError
    await expect(
      handler.execute({
        paymentId,
        payerAccountId,
        amountVnd: 9_999_999n,
      }),
    ).rejects.toThrow(JournalConflictError);

    // Direct SQL UPDATE or DELETE on journals / journal_entries is rejected by immutability triggers
    await expect(
      ledgerPool.query('DELETE FROM journal_entries WHERE journal_id = $1', [
        results[0]!.journalId,
      ]),
    ).rejects.toThrow(/append-only/);

    await expect(
      ledgerPool.query('UPDATE journals SET operation = $2 WHERE id = $1', [
        results[0]!.journalId,
        'TAMPERED',
      ]),
    ).rejects.toThrow(/append-only/);

    // Direct SQL INSERT of 1-entry unbalanced journal is rejected by deferred constraint trigger on commit
    const badJournalId = randomUUID();
    await expect(
      runPoolTransaction(ledgerPool, async (client) => {
        await client.query(
          `INSERT INTO journals (id, payment_id, operation) VALUES ($1, $2, 'CAPTURE')`,
          [badJournalId, randomUUID()],
        );
        await client.query(
          `INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd)
           VALUES ($1, '00000000-0000-0000-0000-000000000001', 1000)`,
          [badJournalId],
        );
      }),
    ).rejects.toThrow(/must have >= 2 entries and sum = 0/);
  });

  it('VER-INV-01 (WS-3 Verification): enforces idempotent Redis challenge creation, leased OTP delivery, VerifyChallenge replay defense, Redis scrubbing, and PG durable evidence', async () => {
    const challengeStore = new RedisOtpChallengeAdapter(verificationRedis);
    const uow = new PostgresVerificationUnitOfWork(verificationPool);
    const otpKey = 'local-dev-otp-hmac-key-must-be-at-least-32-chars';

    const createHandler = new CreateChallengeHandler(
      new OtpChallengeIssuance(challengeStore, uow, new NodeOtpCryptography(otpKey)),
    );
    const claimHandler = new ClaimOtpDeliveryHandler(
      challengeStore,
      uow,
      new NodeOtpCryptography(otpKey),
    );
    const verifyHandler = new VerifyChallengeHandler(
      challengeStore,
      uow,
      new NodeOtpCryptography(otpKey),
    );

    const paymentId = randomUUID();
    const payerId = randomUUID();

    const firstCreate = await createHandler.execute({
      paymentId,
      payerId,
      recipientEmail: 'student@example.com',
      amountVnd: 1_500_000n,
    });
    const secondCreate = await createHandler.execute({
      paymentId,
      payerId,
      recipientEmail: 'student@example.com',
      amountVnd: 1_500_000n,
    });

    expect(secondCreate.challengeId).toBe(firstCreate.challengeId);

    // Claim OTP delivery payload once while lease is active (second concurrent claim returns NOT_FOUND)
    const claimed1 = await claimHandler.execute({ paymentId });
    expect(claimed1.result).toBe('SUCCESS');
    if (claimed1.result !== 'SUCCESS') throw new Error('Delivery claim should succeed');
    expect(claimed1.otpCode).toMatch(/^\d{6}$/);

    const claimed2 = await claimHandler.execute({ paymentId });
    expect(claimed2.result).toBe('NOT_FOUND');
    expect(claimed2).not.toHaveProperty('otpCode');

    // First verify succeeds and persists durable PG verification evidence
    const verify1 = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode,
      verifyIdempotencyKey: 'idem-key-1',
    });
    expect(verify1.result).toBe('SUCCESS');

    // Ephemeral Redis challenge and encrypted delivery payload keys are scrubbed after SUCCESS
    const [chalExists, delivExists] = await Promise.all([
      verificationRedis.exists(otpChallengeKey(paymentId)),
      verificationRedis.exists(otpDeliveryKey(paymentId)),
    ]);
    expect(chalExists).toBe(0);
    expect(delivExists).toBe(0);

    // Outbox event banking.verification.otp-verified.v1 and durable verification evidence exist in PG
    const verificationRow = await verificationPrisma.otpVerification.findUnique({
      where: { paymentId },
    });
    expect(verificationRow).not.toBeNull();

    const outboxRow = await verificationPrisma.otpOutboxEvent.findFirst({
      where: { partitionKey: payerId, topic: 'banking.verification.events.v1' },
    });
    expect(outboxRow).not.toBeNull();

    // Replay with identical code and verifyIdempotencyKey returns SUCCESS
    const verifyReplaySame = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode,
      verifyIdempotencyKey: 'idem-key-1',
    });
    expect(verifyReplaySame.result).toBe('SUCCESS');

    // Replay with wrong OTP code or different idempotency key returns ALREADY_CONSUMED (F-20 / B3)
    const verifyWrongCode = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode === '000000' ? '999999' : '000000',
      verifyIdempotencyKey: 'idem-key-1',
    });
    expect(verifyWrongCode.result).toBe('ALREADY_CONSUMED');

    const verifyDifferentKey = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode,
      verifyIdempotencyKey: 'idem-key-2',
    });
    expect(verifyDifferentKey.result).toBe('ALREADY_CONSUMED');

    // Reissuing or creating a fresh challenge after CONSUMED is durably blocked by otp_verifications
    await expect(
      createHandler.execute({
        paymentId,
        payerId,
        recipientEmail: 'student@example.com',
        amountVnd: 1_500_000n,
      }),
    ).rejects.toThrow(ChallengeAlreadyFinalizedError);
  });

  it('VER-CON-01 (WS-3 Payment): enforces Payment OCC version checks, SUCCEEDED immutability trigger, and INV-002 unique succeeded obligation index', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const paymentId = randomUUID();
    const payerId = randomUUID();
    const obligationId = randomUUID();

    const payment = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId,
      accountId: randomUUID(),
      studentId: 'STU-100',
      obligationId,
      obligationVersion: 'v1',
      amountVnd: 5_000_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'payer@example.com',
    });

    await runPoolTransaction(paymentPool, (client) => paymentRepo.save(payment, client));

    // Load two concurrent copies of the same Payment
    const [copy1, copy2] = await Promise.all([
      runPoolTransaction(paymentPool, (client) => paymentRepo.findById(paymentId, client)),
      runPoolTransaction(paymentPool, (client) => paymentRepo.findById(paymentId, client)),
    ]);
    expect(copy1).not.toBeNull();
    expect(copy2).not.toBeNull();

    copy1!.markProcessing();
    await runPoolTransaction(paymentPool, (client) => paymentRepo.update(copy1!, client));

    // Stale copy2 update must throw OptimisticConcurrencyError (F-07 / C1)
    copy2!.markFailed('OTP_EXPIRED', new Date());
    await expect(
      runPoolTransaction(paymentPool, (client) => paymentRepo.update(copy2!, client)),
    ).rejects.toThrow(OptimisticConcurrencyError);

    // Transition copy1 to SUCCEEDED
    completeFixturePayment(copy1!);
    await runPoolTransaction(paymentPool, (client) => paymentRepo.update(copy1!, client));

    // PostgreSQL trigger blocks mutating a SUCCEEDED payment back to FAILED
    await expect(
      paymentPool.query(`UPDATE payments SET status = 'FAILED' WHERE id = $1`, [paymentId]),
    ).rejects.toThrow(/terminal SUCCEEDED status/);

    // Partial unique index uq_payments_succeeded_obligation blocks a second SUCCEEDED payment for the same obligationId (INV-002)
    const secondPayment = Payment.create({
      createdAt: new Date(),
      id: randomUUID(),
      payerId,
      accountId: randomUUID(),
      studentId: 'STU-100',
      obligationId,
      obligationVersion: 'v1',
      amountVnd: 5_000_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'payer@example.com',
    });
    secondPayment.markProcessing();
    completeFixturePayment(secondPayment);
    await expect(
      runPoolTransaction(paymentPool, (client) => paymentRepo.save(secondPayment, client)),
    ).rejects.toThrow(/uq_payments_succeeded_obligation/);
  });

  it('VER-ACC-OUTBOX-01: generates monotonic payerSeq and complete settlement balance triples', async () => {
    const outboxRepo = new PostgresAccountOutboxRepository();
    const accountsRepo = new PostgresAccountRepository(accountPool);
    const opsRepo = new PostgresAccountOperationRepository();
    const customersRepo = new PostgresCustomerRepository(accountPool);
    const uow = new PostgresAccountUnitOfWork(accountPool);

    const customerId = randomUUID();
    const accountId = randomUUID();
    const payment1 = randomUUID();
    const payment2 = randomUUID();

    const customer = Customer.create({
      id: customerId,
      username: `wm_${customerId.slice(0, 8)}`,
      passwordHash: 'hash',
      fullName: 'Watermark Test',
      phone: '0900000001',
      email: 'wm@example.com',
    });
    const account = Account.create({
      id: accountId,
      customerId,
      accountNumber: `ACC-${customerId.slice(0, 8)}`,
      postedBalanceVnd: 10_000_000n,
    });
    await runPoolTransaction(accountPool, async (c) => {
      await customersRepo.save(customer, c);
      await accountsRepo.save(account, c);
    });

    const reserveHandler = new ReserveFundsHandler(
      accountSettlementFixture(uow, accountsRepo, opsRepo, outboxRepo),
      settlementId,
      () => new Date(),
    );
    const releaseHandler = new ReleaseReservationHandler(
      accountSettlementFixture(uow, accountsRepo, opsRepo, outboxRepo),
      settlementId,
      () => new Date(),
    );
    const captureHandler = new CaptureReservationHandler(
      accountSettlementFixture(uow, accountsRepo, opsRepo, outboxRepo),
      settlementId,
      () => new Date(),
    );
    const updateHandler = new UpdateCustomerAccountHandler(
      uow,
      customersRepo,
      accountsRepo,
      outboxRepo,
      opsRepo,
    );

    await reserveHandler.execute({ accountId, paymentId: payment1, amountVnd: 1_500_000n });
    await releaseHandler.execute({ paymentId: payment1, reason: 'SAGA_COMPENSATION' });
    await reserveHandler.execute({ accountId, paymentId: payment2, amountVnd: 2_000_000n });
    await captureHandler.execute({ paymentId: payment2, amountVnd: 2_000_000n });
    await expect(
      updateHandler.execute({ customerId, fullName: 'Updated Watermark Test' }),
    ).resolves.toMatchObject({
      kind: 'updated',
      account: { postedBalanceVnd: '8000000', reservedVnd: '0', availableBalanceVnd: '8000000' },
    });

    const { rows } = await accountPool.query<{
      event_type: string;
      payload: {
        payerSeq: string;
        payload: {
          resultingPostedVnd?: string;
          resultingReservedVnd?: string;
          resultingAvailableVnd?: string;
        };
      };
    }>(
      `SELECT event_type, payload FROM account_outbox_events WHERE partition_key = $1 ORDER BY occurred_at ASC`,
      [customerId],
    );

    expect(rows).toHaveLength(5);
    expect(rows.map((r) => [r.event_type, r.payload.payerSeq])).toEqual([
      ['banking.account.funds-reserved.v1', '1'],
      ['banking.account.funds-released.v1', '2'],
      ['banking.account.funds-reserved.v1', '3'],
      ['banking.account.funds-captured.v1', '4'],
      ['banking.customer.updated.v1', '5'],
    ]);

    // Every event carries complete balance triple (never partial or missing)
    expect(rows[0]!.payload.payload).toMatchObject({
      resultingPostedVnd: '10000000',
      resultingReservedVnd: '1500000',
      resultingAvailableVnd: '8500000',
    });
    expect(rows[1]!.payload.payload).toMatchObject({
      resultingPostedVnd: '10000000',
      resultingReservedVnd: '0',
      resultingAvailableVnd: '10000000',
    });
    expect(rows[2]!.payload.payload).toMatchObject({
      resultingPostedVnd: '10000000',
      resultingReservedVnd: '2000000',
      resultingAvailableVnd: '8000000',
    });
    expect(rows[3]!.payload.payload).toMatchObject({
      resultingPostedVnd: '8000000',
      resultingReservedVnd: '0',
      resultingAvailableVnd: '8000000',
    });
  });
});
