import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient as AccountPrismaClient } from '@prisma/client-account';
import { PrismaClient as LedgerPrismaClient } from '@prisma/client-ledger';
import { PrismaClient as VerificationPrismaClient } from '@prisma/client-verification';
import { PrismaClient as PaymentPrismaClient } from '@prisma/client-payment';
import {
  CaptureResult,
  ClaimOtpDeliveryResult,
  ReservationResult,
  VerifyChallengeResult,
} from '@ibanking/contracts';
import { runPoolTransaction, runSqlMigrations } from '@ibanking/runtime';
import { ReserveFundsHandler } from '../../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../../apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../../apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler';
import { UpdateCustomerAccountHandler } from '../../apps/account-service/src/account/application/commands/update-customer-account/update-customer-account.handler';
import { PostgresAccountRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.repository';
import { PostgresCustomerRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-customer.repository';
import { PostgresFundReservationRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-fund-reservation.repository';
import { PostgresAccountOperationRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account-outbox.repository';
import { PostgresAccountUnitOfWork } from '../../apps/account-service/src/account/infrastructure/persistence/postgres-account.unit-of-work';
import { ScryptPasswordHasher } from '../../apps/account-service/src/account/infrastructure/security/scrypt-password-hasher';
import { Account } from '../../apps/account-service/src/account/domain/account.entity';
import { Customer } from '../../apps/account-service/src/account/domain/customer.entity';
import {
  JournalConflictError,
  PostCaptureJournalHandler,
} from '../../apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import { PostgresLedgerUnitOfWork } from '../../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import { CreateChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/create-challenge.handler';
import { ClaimOtpDeliveryHandler } from '../../apps/verification-service/src/verification/application/commands/claim-otp-delivery.handler';
import { VerifyChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/verify-challenge.handler';
import { PostgresOtpChallengeRepository } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-otp-challenge.repository';
import { PostgresOtpDeliveryPayloadAdapter } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-otp-delivery-payload.adapter';
import { PostgresOtpOutboxAdapter } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-otp-outbox.adapter';
import { PostgresVerificationUnitOfWork } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification.unit-of-work';
import {
  OptimisticConcurrencyError,
  Payment,
} from '../../apps/payment-service/src/payment/domain/payment.entity';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);

const ACCOUNT_DB_URL = `postgresql://account_user:account_password@${PG_HOST}:${PG_PORT}/account_db`;
const LEDGER_DB_URL = `postgresql://ledger_user:ledger_password@${PG_HOST}:${PG_PORT}/ledger_db`;
const VERIFICATION_DB_URL = `postgresql://verification_user:verification_password@${PG_HOST}:${PG_PORT}/verification_db`;
const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;

describe('Phase 0 & Phase 1 Real PostgreSQL Integration Suite (VER-PRI-01, VER-CON-01, VER-INV-01)', () => {
  let accountPool: Pool;
  let ledgerPool: Pool;
  let verificationPool: Pool;
  let paymentPool: Pool;

  let accountPrisma: AccountPrismaClient;
  let ledgerPrisma: LedgerPrismaClient;
  let verificationPrisma: VerificationPrismaClient;
  let paymentPrisma: PaymentPrismaClient;

  beforeAll(async () => {
    accountPool = new Pool({ connectionString: ACCOUNT_DB_URL, max: 10 });
    ledgerPool = new Pool({ connectionString: LEDGER_DB_URL, max: 10 });
    verificationPool = new Pool({ connectionString: VERIFICATION_DB_URL, max: 10 });
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 10 });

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
    expect(verMigrations.rows.map((r) => r.name)).toContain('0002_otp_replay_outbox_and_scrub.sql');
    expect(payMigrations.rows.map((r) => r.name)).toContain(
      '0002_operations_occ_saga_watermarks_outbox.sql',
    );

    const ledgerSystemCount = await ledgerPrisma.ledgerAccount.count();
    expect(ledgerSystemCount).toBeGreaterThanOrEqual(1);
  });

  it('VER-CON-01 (WS-2 Account): preserves reserved_vnd under concurrent UpdateCustomerAccount & ReserveFunds and enforces terminal hold statuses', async () => {
    const customerRepo = new PostgresCustomerRepository(accountPool);
    const accountRepo = new PostgresAccountRepository(accountPool);
    const reservationRepo = new PostgresFundReservationRepository(accountPool);
    const operationRepo = new PostgresAccountOperationRepository(accountPool);
    const outboxRepo = new PostgresAccountOutboxRepository(accountPool);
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

    const paymentId1 = randomUUID();
    const paymentId2 = randomUUID();

    // Run ReserveFunds(3,000,000) and UpdateCustomerAccount(postedBalanceVnd: 15,000,000) concurrently
    const [reserveRes, updateRes] = await Promise.all([
      reserveHandler.execute({
        accountId,
        paymentId: paymentId1,
        amountVnd: 3_000_000n,
        ttlSeconds: 300,
      }),
      updateCustomerHandler.execute({
        customerId,
        postedBalanceVnd: 15_000_000n,
      }),
    ]);

    expect(reserveRes.result).toBe(ReservationResult.SUCCESS);
    expect(updateRes.kind).toBe('updated');

    // Verify reserved_vnd is strictly 3,000,000 and posted_balance_vnd is 15,000,000 (zero lost update!)
    const dbAccount = await accountPrisma.account.findUniqueOrThrow({ where: { id: accountId } });
    expect(dbAccount.postedBalanceVnd).toBe(15_000_000n);
    expect(dbAccount.reservedVnd).toBe(3_000_000n);

    // Reject admin balance reduction below reserved_vnd (3,000,000)
    await expect(
      updateCustomerHandler.execute({
        customerId,
        postedBalanceVnd: 2_000_000n,
      }),
    ).rejects.toThrow(/active fund reservations/);

    // Capture with mismatched amount returns typed AMOUNT_MISMATCH without mutating balance
    const mismatchCapture = await captureHandler.execute({
      paymentId: paymentId1,
      amountVnd: 9_999_999n,
    });
    expect(mismatchCapture.result).toBe(CaptureResult.AMOUNT_MISMATCH);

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
    expect(replayAfterRelease.result).toBe(ReservationResult.ALREADY_RELEASED);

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
    expect(capRes.result).toBe(CaptureResult.SUCCESS);

    const replayAfterCapture = await reserveHandler.execute({
      accountId,
      paymentId: paymentId2,
      amountVnd: 4_000_000n,
      ttlSeconds: 300,
    });
    expect(replayAfterCapture.result).toBe(ReservationResult.ALREADY_CAPTURED);
  });

  it('VER-INV-01 (WS-2 Ledger): handles 5 concurrent PostCaptureJournal calls without 23503, rejects conflicting replays, and enforces PG immutability & balance triggers', async () => {
    const uow = new PostgresLedgerUnitOfWork(ledgerPool);
    const handler = new PostCaptureJournalHandler(uow);

    const paymentId = randomUUID();
    const payerAccountId = randomUUID();

    // 5 concurrent calls for the same paymentId
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        handler.execute({
          paymentId,
          payerAccountId,
          amountVnd: 2_500_000n,
          correlationId: `corr-${idx}`,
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
        correlationId: 'corr-conflict',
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

  it('VER-INV-01 (WS-3 Verification): enforces idempotent challenge creation, single-claim OTP delivery, VerifyChallenge replay defense, payload scrubbing, and outbox event append', async () => {
    const repo = new PostgresOtpChallengeRepository(verificationPool);
    const outbox = new PostgresOtpOutboxAdapter(verificationPool);
    const deliveryPayload = new PostgresOtpDeliveryPayloadAdapter(verificationPool);
    const uow = new PostgresVerificationUnitOfWork(verificationPool, repo, outbox, deliveryPayload);
    const otpKey = 'local-dev-otp-hmac-key-must-be-at-least-32-chars';

    const createHandler = new CreateChallengeHandler(uow);
    const claimHandler = new ClaimOtpDeliveryHandler(uow);
    const verifyHandler = new VerifyChallengeHandler(uow);

    const paymentId = randomUUID();
    const payerId = randomUUID();

    const firstCreate = await createHandler.execute({
      paymentId,
      payerId,
      recipientEmail: 'student@example.com',
      amountVnd: 1_500_000n,
      otpKey,
    });
    const secondCreate = await createHandler.execute({
      paymentId,
      payerId,
      recipientEmail: 'student@example.com',
      amountVnd: 1_500_000n,
      otpKey,
    });

    expect(secondCreate.challengeId).toBe(firstCreate.challengeId);

    // Claim OTP delivery payload once (single-claim invariant WS-1: second claim returns NOT_FOUND because claimed_at IS NOT NULL)
    const claimed1 = await claimHandler.execute({ paymentId, otpKey });
    expect(claimed1.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(claimed1.otpCode).toMatch(/^\d{6}$/);

    const claimed2 = await claimHandler.execute({ paymentId, otpKey });
    expect(claimed2.result).toBe(ClaimOtpDeliveryResult.NOT_FOUND);
    expect(claimed2.otpCode).toBe('');

    // First verify succeeds
    const verify1 = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode,
      otpKey,
      verifyIdempotencyKey: 'idem-key-1',
    });
    expect(verify1.result).toBe(VerifyChallengeResult.SUCCESS);

    // Encrypted OTP payload row is scrubbed after SUCCESS
    const payloadRow = await verificationPrisma.otpDeliveryPayload.findUnique({
      where: { paymentId },
    });
    expect(payloadRow).toBeNull();

    // Outbox event banking.verification.otp-verified.v1 is persisted
    const outboxRow = await verificationPrisma.otpOutboxEvent.findFirst({
      where: { partitionKey: payerId, topic: 'banking.verification.events.v1' },
    });
    expect(outboxRow).not.toBeNull();

    // Replay with identical code and verifyIdempotencyKey returns SUCCESS
    const verifyReplaySame = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode,
      otpKey,
      verifyIdempotencyKey: 'idem-key-1',
    });
    expect(verifyReplaySame.result).toBe(VerifyChallengeResult.SUCCESS);

    // Replay with wrong OTP code '000000' or different idempotency key returns ALREADY_CONSUMED (F-20 / B3)
    const verifyWrongCode = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode === '000000' ? '999999' : '000000',
      otpKey,
      verifyIdempotencyKey: 'idem-key-1',
    });
    expect(verifyWrongCode.result).toBe(VerifyChallengeResult.ALREADY_CONSUMED);

    const verifyDifferentKey = await verifyHandler.execute({
      paymentId,
      otpCode: claimed1.otpCode,
      otpKey,
      verifyIdempotencyKey: 'idem-key-2',
    });
    expect(verifyDifferentKey.result).toBe(VerifyChallengeResult.ALREADY_CONSUMED);
  });

  it('VER-CON-01 (WS-3 Payment): enforces Payment OCC version checks, SUCCEEDED immutability trigger, and INV-002 unique succeeded obligation index', async () => {
    const paymentRepo = new PostgresPaymentRepository();
    const paymentId = randomUUID();
    const payerId = randomUUID();
    const obligationId = randomUUID();

    const payment = Payment.create({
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
    copy2!.markFailed('OTP_EXPIRED');
    await expect(
      runPoolTransaction(paymentPool, (client) => paymentRepo.update(copy2!, client)),
    ).rejects.toThrow(OptimisticConcurrencyError);

    // Transition copy1 to SUCCEEDED
    copy1!.placeHold(new Date(Date.now() + 60_000), {}, 'fp-1');
    copy1!.markSucceeded({
      status: 'ACCEPTED',
      settlementReference: `SET-${paymentId.slice(0, 8)}`,
    });
    await runPoolTransaction(paymentPool, (client) => paymentRepo.update(copy1!, client));

    // PostgreSQL trigger blocks mutating a SUCCEEDED payment back to FAILED
    await expect(
      paymentPool.query(`UPDATE payments SET status = 'FAILED' WHERE id = $1`, [paymentId]),
    ).rejects.toThrow(/terminal SUCCEEDED status/);

    // Partial unique index uq_payments_succeeded_obligation blocks a second SUCCEEDED payment for the same obligationId (INV-002)
    const secondPayment = Payment.create({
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
    secondPayment.placeHold(new Date(Date.now() + 60_000), {}, 'fp-2');
    secondPayment.markSucceeded({
      status: 'ACCEPTED',
      settlementReference: `SET-2-${paymentId.slice(0, 8)}`,
    });
    await expect(
      runPoolTransaction(paymentPool, (client) => paymentRepo.save(secondPayment, client)),
    ).rejects.toThrow(/uq_payments_succeeded_obligation/);
  });
});
