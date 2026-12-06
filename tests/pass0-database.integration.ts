import { Payment, PaymentSaga } from '../apps/payment-service/src/payment/domain';
import { ApplyUniversityOutcomeHandler } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler';
import { ApplyUniversityOutcomeCommand } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.command';
import { SagaCommandDispatcher } from '../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { PostgresPaymentRepository } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresPaymentUnitOfWork } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { PostgresUniversityInboxRepository } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-university-inbox.repository';
import { PostgresPaymentOutboxRepository } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Postgres, runSqlMigrations } from '@ibanking/runtime/postgres';
import { loadConfig } from '@ibanking/runtime/config';
import { DecideConfirmationCommand } from '../apps/tuition/src/tuition/application/commands/decide-confirmation/decide-confirmation.command';
import { DecideConfirmationHandler } from '../apps/tuition/src/tuition/application/commands/decide-confirmation/decide-confirmation.handler';
import { PostgresConfirmationUnitOfWork } from '../apps/tuition/src/tuition/infrastructure/persistence/transactions/postgres-confirmation.unit-of-work';
import { PostgresCustomerRepository } from '../apps/account-service/src/account/infrastructure/persistence/postgres-customer.repository';
import { PostgresAccountRepository } from '../apps/account-service/src/account/infrastructure/persistence/postgres-account.repository';
import { PostgresAccountOperationRepository } from '../apps/account-service/src/account/infrastructure/persistence/postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from '../apps/account-service/src/account/infrastructure/persistence/postgres-account-outbox.repository';
import { PostgresAccountUnitOfWork } from '../apps/account-service/src/account/infrastructure/persistence/postgres-account.unit-of-work';
import { ReserveFundsHandler } from '../apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler';
import { CaptureResult, ReservationResult } from '@ibanking/contracts';
import { PostgresPaymentStatusDao } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-status.dao';
import { CqrsPaymentHistoryRouter } from '../apps/history-projection-service/src/projection/application/queries/cqrs-read-routers';
import { MongoPaymentHistoryDao } from '../apps/history-projection-service/src/projection/infrastructure/persistence/dao/mongo-payment-history.dao';
import { MongoReadProjectionWatermarkDao } from '../apps/history-projection-service/src/projection/infrastructure/persistence/dao/mongo-read-projection-watermark.dao';
import {
  MONGO_COLLECTIONS,
  MongoReadService,
  toBsonLong,
  type PayerProjectionWatermarkDocument,
} from '../apps/history-projection-service/src/projection/infrastructure/persistence/mongo-read.service';
import { startFixture, waitFor } from './support/pass0-containers';

const bankId = 'pass0';
const pgImage = 'postgres:16.15-alpine';
const mongoImage = 'mongo:7';

describe('Pass 0 · isolated databases', () => {
  const fixtures: ReturnType<typeof startFixture>[] = [];
  const pools: Pool[] = [];
  let account: Pool;
  let payment: Pool;
  let tuition: Pool;
  let tuitionDb: Postgres;
  let confirmationUow: PostgresConfirmationUnitOfWork;
  let decisionHandler: DecideConfirmationHandler;
  let readModel: MongoReadService;

  beforeAll(async () => {
    const password = randomUUID();
    const postgres = startFixture(pgImage, 5432, [
      '--tmpfs',
      '/var/lib/postgresql/data',
      '--env',
      'POSTGRES_PASSWORD=' + password,
    ]);
    fixtures.push(postgres);
    const baseUrl = 'postgresql://postgres:' + password + '@127.0.0.1:' + postgres.port;
    function openPool(database: string, applicationName: string) {
      const pool = new Pool({
        connectionString: baseUrl + '/' + database,
        application_name: applicationName,
        max: 8,
        connectionTimeoutMillis: 1_000,
        statement_timeout: 15_000,
      });
      pools.push(pool);
      return pool;
    }
    const admin = openPool('postgres', 'pass0-setup');
    await waitFor(
      () =>
        admin
          .query('SELECT 1')
          .then(() => true)
          .catch(() => undefined),
      pgImage,
      15_000,
    );
    // Each database gets the unmodified migrations of its owning context.
    await admin.query('CREATE DATABASE pass0_tuition');
    await admin.query('CREATE DATABASE pass0_account');
    await admin.query('CREATE DATABASE pass0_payment');
    tuition = openPool('pass0_tuition', 'pass0-observer');
    account = openPool('pass0_account', 'pass0-account');
    payment = openPool('pass0_payment', 'pass0-payment');
    const tuitionUrl = baseUrl + '/pass0_tuition?application_name=pass0-decision';
    const tuitionConfig = loadConfig('tuition', {
      DATABASE_URL: tuitionUrl,
      DATABASE_TIMEOUT_MS: '15000',
      PARTNER_BANK_ID: bankId,
      BANK_PARTNER_TOKEN: randomUUID(),
      PORT: '3102',
      TUITION_CALLBACK_TOKEN: randomUUID(),
      WORK_POLL_MS: '100',
      WORK_LEASE_MS: '10000',
      WORK_ATTEMPT_LIMIT: '4',
      WORK_INQUIRY_MS: '500',
      BANKING_BASE_URL: 'http://127.0.0.1:1',
      PARTNER_HTTP_TIMEOUT_MS: '1000',
      TUITION_MAX_WINDOW_SECONDS: '60',
      STUDENT_BASE_URL: 'http://127.0.0.1:1',
    });
    tuitionDb = new Postgres(tuitionConfig);
    confirmationUow = new PostgresConfirmationUnitOfWork(tuitionDb, tuitionConfig);
    decisionHandler = new DecideConfirmationHandler(confirmationUow, bankId, randomUUID);
    await Promise.all([
      tuitionDb.migrate('apps/tuition/migrations'),
      runSqlMigrations(account, 'apps/account-service/migrations'),
      runSqlMigrations(
        payment,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    ]);
  }, 90_000);

  afterAll(async () => {
    const closed = await Promise.allSettled([
      readModel?.onApplicationShutdown(),
      tuitionDb?.onApplicationShutdown(),
      ...pools.map((pool) => pool.end()),
    ]);
    const stopped = await Promise.allSettled(fixtures.map(async (fixture) => fixture.stop()));
    const errors = [...closed, ...stopped].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, 'Failed to close Pass 0 fixtures');
  }, 90_000);

  it('University U1: an obligation lock wait crossing the cutoff commits CLOSED with no settlement', async () => {
    const obligationId = randomUUID();
    const paymentId = randomUUID();
    await tuition.query(
      "INSERT INTO obligations (id,mssv,amount_vnd,version,status) VALUES ($1,'PASS0001',1,'1','OPEN')",
      [obligationId],
    );
    const blocker = await tuition.connect();

    let decision: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      const {
        rows: [lock],
      } = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const {
        rows: [window],
      } = await tuition.query<{ cutoff: Date }>(
        "SELECT clock_timestamp() + interval '5 seconds' AS cutoff",
      );
      const envelope = {
        obligationId,
        amountVnd: '1',
        expectedVersion: '1',
        currency: 'VND',
        acceptUntil: window.cutoff.toISOString(),
      };
      await tuition.query(
        "INSERT INTO confirmation_operations (bank_id,payment_id,fingerprint,accept_until,request_envelope,outcome) VALUES ($1,$2,$3,$4,$5,'QUEUED')",
        [bankId, paymentId, 'a'.repeat(64), window.cutoff, envelope],
      );
      await blocker.query('SELECT id FROM obligations WHERE id=$1 FOR UPDATE', [obligationId]);
      decision = decisionHandler.execute(new DecideConfirmationCommand(paymentId));
      // Keep a rejected decision observable without an unhandled rejection while polling the barrier.
      void decision.catch(() => {});
      const blockedBeforeCutoff = await waitFor(
        async () => {
          const {
            rows: [match],
          } = await tuition.query<{ before_cutoff: boolean }>(
            "SELECT clock_timestamp() < $2 AS before_cutoff FROM pg_stat_activity WHERE application_name='pass0-decision' AND $1 = ANY(pg_blocking_pids(pid)) AND query LIKE '%FROM obligations%'",
            [lock.pid, window.cutoff],
          );
          return match?.before_cutoff;
        },
        'University decision blocked before cutoff',
        4_000,
      );
      expect(blockedBeforeCutoff).toBe(true);
      await waitFor(
        async () => {
          const {
            rows: [clock],
          } = await tuition.query<{ expired: boolean }>(
            'SELECT clock_timestamp() >= $1 AS expired',
            [window.cutoff],
          );
          return clock.expired || undefined;
        },
        'PostgreSQL acceptance cutoff',
        6_000,
      );
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await decision;
    }
    const {
      rows: [terminal],
    } = await tuition.query(
      `SELECT o.outcome, b.status, s.id AS settlement_id,
              (o.result->>'recordedAt')::timestamptz >= o.accept_until AS decided_at_or_after_cutoff,
              o.result->>'code' AS code,
              (SELECT count(*)::int FROM work WHERE bank_id = $1 AND payment_id = $2 AND operation = 'CALLBACK') AS callback_jobs
       FROM confirmation_operations o JOIN obligations b ON b.id=$3
       LEFT JOIN settlements s ON s.bank_id=o.bank_id AND s.payment_id=o.payment_id
       WHERE o.bank_id=$1 AND o.payment_id=$2`,
      [bankId, paymentId, obligationId],
    );
    expect(terminal).toEqual({
      outcome: 'CLOSED',
      status: 'OPEN',
      settlement_id: null,
      code: 'ACCEPTANCE_WINDOW_ELAPSED',
      decided_at_or_after_cutoff: true,
      callback_jobs: 1,
    });
  });

  async function queueConfirmation(obligationId: string, paymentId: string) {
    const {
      rows: [deadline],
    } = await tuition.query<{ cutoff: Date }>(
      "SELECT clock_timestamp() + interval '30 seconds' AS cutoff",
    );
    const envelope = {
      obligationId,
      amountVnd: '1',
      expectedVersion: '1',
      currency: 'VND',
      acceptUntil: deadline.cutoff.toISOString(),
    };
    await tuition.query(
      "INSERT INTO confirmation_operations (bank_id,payment_id,fingerprint,accept_until,request_envelope,outcome) VALUES ($1,$2,$3,$4,$5,'QUEUED')",
      [bankId, paymentId, 'b'.repeat(64), deadline.cutoff, envelope],
    );
  }

  it('University contention commits one settlement and one callback per operation', async () => {
    const [obligationId, firstPaymentId, secondPaymentId] = Array.from({ length: 3 }, () =>
      randomUUID(),
    );
    await tuition.query(
      "INSERT INTO obligations (id,mssv,amount_vnd,version,status) VALUES ($1,'PASS0002',1,'1','OPEN')",
      [obligationId],
    );
    await Promise.all(
      [firstPaymentId, secondPaymentId].map((paymentId) =>
        queueConfirmation(obligationId, paymentId),
      ),
    );
    await Promise.all(
      [firstPaymentId, firstPaymentId, secondPaymentId].map((paymentId) =>
        decisionHandler.execute(new DecideConfirmationCommand(paymentId)),
      ),
    );
    const { rows } = await tuition.query(
      `SELECT o.outcome, o.result->>'code' AS code,
              (SELECT count(*)::int FROM settlements WHERE bank_id=o.bank_id AND payment_id=o.payment_id) AS settlements,
              (SELECT count(*)::int FROM work WHERE bank_id=o.bank_id AND payment_id=o.payment_id AND operation='CALLBACK') AS callback_jobs
       FROM confirmation_operations o
       WHERE o.bank_id=$1 AND o.payment_id IN ($2,$3)
       ORDER BY outcome`,
      [bankId, firstPaymentId, secondPaymentId],
    );
    expect(rows).toEqual([
      { outcome: 'ACCEPTED', code: null, settlements: 1, callback_jobs: 1 },
      { outcome: 'REJECTED', code: 'ALREADY_PAID', settlements: 0, callback_jobs: 1 },
    ]);
    await expect(
      tuition.query("UPDATE obligations SET status='OPEN' WHERE id=$1", [obligationId]),
    ).rejects.toMatchObject({ code: 'P0F02' });
  });

  it('University rolls back PAID after a failed settlement insert and leaves confirmation retryable', async () => {
    const [obligationId, paymentId] = Array.from({ length: 2 }, () => randomUUID());
    await tuition.query(
      "INSERT INTO obligations (id,mssv,amount_vnd,version,status) VALUES ($1,'PASS0003',1,'1','OPEN')",
      [obligationId],
    );
    await queueConfirmation(obligationId, paymentId);
    const failingHandler = new DecideConfirmationHandler(
      confirmationUow,
      bankId,
      () => 'invalid-uuid',
    );
    const command = new DecideConfirmationCommand(paymentId);
    await expect(failingHandler.execute(command)).rejects.toMatchObject({ code: '22P02' });

    const readState = () =>
      tuition.query(
        `SELECT b.status, o.outcome, o.result IS NULL AS unresolved,
              (SELECT count(*)::int FROM work WHERE bank_id=$1 AND payment_id=$2 AND operation='CALLBACK') AS callback_jobs
       FROM confirmation_operations o JOIN obligations b ON b.id=$3
       WHERE o.bank_id=$1 AND o.payment_id=$2`,
        [bankId, paymentId, obligationId],
      );
    expect((await readState()).rows).toEqual([
      { status: 'OPEN', outcome: 'QUEUED', unresolved: true, callback_jobs: 0 },
    ]);
    await decisionHandler.execute(command);
    expect((await readState()).rows).toEqual([
      { status: 'PAID', outcome: 'ACCEPTED', unresolved: false, callback_jobs: 1 },
    ]);
  });

  it('A1 protects financial rows and blocks ordinary database deletes and balance edits', async () => {
    const [payer, wallet, hold, operation] = Array.from({ length: 4 }, () => randomUUID());
    await account.query('CREATE ROLE pass1_account_runtime');
    await account.query(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pass1_account_runtime',
    );
    const tx = await account.connect();
    try {
      await tx.query('BEGIN');
      await tx.query('SET LOCAL ROLE pass1_account_runtime');
      await tx.query(
        "INSERT INTO customers (id,username,password_hash,full_name,email,phone) VALUES ($1,'fixture','unused','Fixture','a@example.test','0')",
        [payer],
      );
      await tx.query(
        "INSERT INTO accounts (id,customer_id,account_number,posted_balance_vnd,reserved_vnd) VALUES ($1,$2,'fixture',2,1)",
        [wallet, payer],
      );
      await tx.query(
        "INSERT INTO fund_reservations (id,account_id,amount_vnd,status,expires_at) VALUES ($1,$2,1,'ACTIVE',clock_timestamp()+interval '1 minute')",
        [hold, wallet],
      );
      await tx.query(
        "INSERT INTO account_operations (id,account_id,payment_id,type,amount_vnd,resulting_posted_vnd,resulting_reserved_vnd) VALUES ($1,$2,$3,'RESERVE',1,2,1)",
        [operation, wallet, hold],
      );
      const customers = new PostgresCustomerRepository(account);
      await tx.query("SET LOCAL ibanking.fixture_admin_enabled = 'on'");
      await tx.query('SAVEPOINT denied');
      await expect(customers.delete(payer, tx)).rejects.toMatchObject({ code: 'P0F01' });
      await tx.query('ROLLBACK TO SAVEPOINT denied');
      await expect(
        tx.query('UPDATE accounts SET posted_balance_vnd = 3 WHERE id=$1', [wallet]),
      ).rejects.toMatchObject({ code: 'P0F01' });
      await tx.query('ROLLBACK TO SAVEPOINT denied');

      await account.query("ALTER DATABASE pass0_account SET ibanking.fixture_admin_enabled = 'on'");
      await expect(customers.delete(payer, tx)).rejects.toMatchObject({ code: 'P0F02' });
      await tx.query('ROLLBACK TO SAVEPOINT denied');
      await expect(
        tx.query('UPDATE accounts SET posted_balance_vnd = 3 WHERE id=$1', [wallet]),
      ).rejects.toMatchObject({ code: 'P0F02' });
      await tx.query('ROLLBACK TO SAVEPOINT denied');
      const disposablePayer = randomUUID();
      const disposableAccount = randomUUID();
      await tx.query(
        "INSERT INTO customers (id,username,password_hash,full_name,email,phone) VALUES ($1,'disposable','unused','Fixture','b@example.test','0')",
        [disposablePayer],
      );
      await tx.query(
        "INSERT INTO accounts (id,customer_id,account_number,posted_balance_vnd) VALUES ($1,$2,'disposable',2)",
        [disposableAccount, disposablePayer],
      );
      await tx.query('UPDATE accounts SET posted_balance_vnd = 3 WHERE id=$1', [disposableAccount]);
      expect(await customers.delete(disposablePayer, tx)).toBe(true);
      expect(
        (await tx.query('SELECT id FROM fund_reservations WHERE id=$1', [hold])).rowCount,
      ).toBe(1);
      expect(
        (await tx.query('SELECT id FROM account_operations WHERE id=$1', [operation])).rowCount,
      ).toBe(1);
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
      await account.query('ALTER DATABASE pass0_account RESET ibanking.fixture_admin_enabled');
    }
  });

  it('preserves a queued University admission and work after fixture admin attempts', async () => {
    const obligationId = randomUUID();
    const paymentId = randomUUID();
    const cutoff = new Date(Date.now() + 60_000).toISOString();
    await tuition.query(
      "INSERT INTO obligations (id,mssv,amount_vnd,version,status) VALUES ($1,'PASS00FIX01',1,'1','OPEN')",
      [obligationId],
    );
    await expect(
      tuition.query("UPDATE obligations SET status='PAID' WHERE id=$1", [obligationId]),
    ).rejects.toMatchObject({ code: 'P0F01' });
    await tuition.query("ALTER DATABASE pass0_tuition SET ibanking.fixture_admin_enabled = 'on'");
    const admission = await tuition.connect();
    const deletion = await tuition.connect();
    let pendingDelete: Promise<unknown> | undefined;
    try {
      await admission.query('BEGIN');
      await admission.query(
        "INSERT INTO confirmation_operations (bank_id,payment_id,fingerprint,accept_until,request_envelope,outcome) VALUES ($1,$2,$3,$4,$5,'QUEUED')",
        [
          bankId,
          paymentId,
          'a'.repeat(64),
          cutoff,
          {
            obligationId,
            expectedVersion: '1',
            amountVnd: '1',
            currency: 'VND',
            acceptUntil: cutoff,
          },
        ],
      );
      await admission.query(
        "INSERT INTO work (id,bank_id,payment_id,operation) VALUES ($1,$2,$3,'DECIDE')",
        [randomUUID(), bankId, paymentId],
      );
      const {
        rows: [admitter],
      } = await admission.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const {
        rows: [admin],
      } = await deletion.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const attemptedDelete = deletion.query('DELETE FROM obligations WHERE id=$1', [obligationId]);
      pendingDelete = attemptedDelete;
      const denied = expect(attemptedDelete).rejects.toMatchObject({ code: 'P0F02' });
      void denied.catch(() => {});
      await waitFor(
        async () => {
          const {
            rows: [barrier],
          } = await tuition.query<{ waiting: boolean }>(
            'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS waiting',
            [admitter.pid, admin.pid],
          );
          return barrier.waiting || undefined;
        },
        'fixture delete waiting for University admission',
        4_000,
      );
      await admission.query('COMMIT');
      await denied;
      await expect(
        tuition.query("UPDATE obligations SET status='PAID' WHERE id=$1", [obligationId]),
      ).rejects.toMatchObject({ code: 'P0F02' });
      await expect(
        tuition.query('DELETE FROM confirmation_operations WHERE payment_id=$1', [paymentId]),
      ).rejects.toMatchObject({ code: 'P0F02' });
      await expect(
        tuition.query('DELETE FROM work WHERE payment_id=$1', [paymentId]),
      ).rejects.toMatchObject({ code: 'P0F02' });
      expect(
        (await tuition.query('SELECT status FROM obligations WHERE id=$1', [obligationId])).rows,
      ).toEqual([{ status: 'OPEN' }]);
      expect(
        (
          await tuition.query('SELECT outcome FROM confirmation_operations WHERE payment_id=$1', [
            paymentId,
          ])
        ).rows,
      ).toEqual([{ outcome: 'QUEUED' }]);
      expect(
        (await tuition.query('SELECT operation FROM work WHERE payment_id=$1', [paymentId])).rows,
      ).toEqual([{ operation: 'DECIDE' }]);
    } finally {
      await admission.query('ROLLBACK');
      admission.release();
      await pendingDelete?.catch(() => undefined);
      deletion.release();
      await tuition.query('ALTER DATABASE pass0_tuition RESET ibanking.fixture_admin_enabled');
    }
  });

  it('preserves ordinary reserve and capture when fixture mutations are disabled', async () => {
    const [payer, wallet, paymentId] = Array.from({ length: 3 }, () => randomUUID());
    await account.query(
      "INSERT INTO customers (id,username,password_hash,full_name,email,phone) VALUES ($1,'capture-fixture','unused','Fixture','c@example.test','0')",
      [payer],
    );
    await account.query(
      "INSERT INTO accounts (id,customer_id,account_number,posted_balance_vnd) VALUES ($1,$2,'capture-fixture',2)",
      [wallet, payer],
    );
    const uow = new PostgresAccountUnitOfWork(account);
    const accounts = new PostgresAccountRepository(account);
    const operations = new PostgresAccountOperationRepository();
    const outbox = new PostgresAccountOutboxRepository();
    const reserve = new ReserveFundsHandler(uow, accounts, operations, outbox);
    const capture = new CaptureReservationHandler(uow, accounts, operations, outbox);
    expect((await reserve.execute({ accountId: wallet, paymentId, amountVnd: 1n })).result).toBe(
      ReservationResult.SUCCESS,
    );
    expect((await capture.execute({ paymentId, amountVnd: 1n })).result).toBe(
      CaptureResult.SUCCESS,
    );
    expect(
      (
        await account.query('SELECT posted_balance_vnd, reserved_vnd FROM accounts WHERE id = $1', [
          wallet,
        ])
      ).rows,
    ).toEqual([{ posted_balance_vnd: '1', reserved_vnd: '0' }]);
    expect(
      (
        await account.query(
          'SELECT type FROM account_operations WHERE payment_id = $1 ORDER BY type',
          [paymentId],
        )
      ).rows,
    ).toEqual([{ type: 'CAPTURE' }, { type: 'RESERVE' }]);
  });

  it('H1 baseline: Mongo history is empty after Payment PostgreSQL records success', async () => {
    const mongo = startFixture(
      mongoImage,
      27017,
      ['--tmpfs', '/data/db', '--tmpfs', '/data/configdb'],
      ['mongod', '--bind_ip_all'],
    );
    fixtures.push(mongo);
    readModel = new MongoReadService(
      loadConfig('history-projection', {
        MONGO_READ_URI: 'mongodb://127.0.0.1:' + mongo.port + '/?directConnection=true',
        MONGO_READ_DB_NAME: 'pass0',
        JWT_SECRET: randomUUID(),
      }),
    );
    await waitFor(
      () =>
        readModel
          .ensureConnected()
          .then(() => true)
          .catch(() => undefined),
      mongoImage,
      15_000,
    ).catch((error: unknown) => {
      throw new Error(mongo.logs(), { cause: error });
    });
    const payerId = randomUUID();
    const {
      rows: [row],
    } = await seedPayments(payment, payerId, 1);
    const status = await new PostgresPaymentStatusDao(payment).findStatus(payerId, row.id);
    expect(status?.status).toBe('SUCCEEDED');
    await payment.query('INSERT INTO payer_watermarks (payer_id,last_seq) VALUES ($1,1)', [
      payerId,
    ]);
    await readModel
      .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
      .insertOne({
        _id: payerId,
        payerId,
        generation: 1,
        maxContiguousSeq: toBsonLong(0n),
        bufferedSeqs: [],
        updatedAt: new Date(),
      });
    const watermarks = new MongoReadProjectionWatermarkDao(readModel);
    expect((await watermarks.findWatermark(payerId))?.maxContiguousSeq).toBe(0n);
    const history = new CqrsPaymentHistoryRouter(new MongoPaymentHistoryDao(readModel), {
      mode: 'read_with_watermark_fallback',
      readWatermarks: watermarks,
    });
    expect(await history.list(payerId, null, 20)).toEqual([]);
  }, 60_000);

  it('serializes simultaneous University evidence and rolls back inbox and intent on write failure', async () => {
    const paymentId = randomUUID();
    const obligationId = randomUUID();
    const deadline = new Date(Date.now() + 60_000);
    const aggregate = Payment.create({
      id: paymentId,
      payerId: randomUUID(),
      accountId: randomUUID(),
      obligationId,
      obligationVersion: '1',
      amountVnd: 10n,
      termsVersion: '1',
      recipientEmail: 'fixture@example.test',
    });
    aggregate.markProcessing();
    aggregate.placeHold(
      deadline,
      {
        obligationId,
        expectedVersion: '1',
        amountVnd: '10',
        currency: 'VND',
        acceptUntil: deadline.toISOString(),
      },
      'b'.repeat(64),
    );
    const saga = PaymentSaga.create({
      id: paymentId,
      payload: {},
      initialStep: 'AWAIT_UNIVERSITY',
    });
    const payments = new PostgresPaymentRepository(payment);
    const sagas = new PostgresPaymentSagaRepository(payment);
    const uow = new PostgresPaymentUnitOfWork(payment);
    const inbox = new PostgresUniversityInboxRepository();
    const outbox = new PostgresPaymentOutboxRepository();
    await uow.transaction(async (tx) => {
      await payments.save(aggregate, tx);
      await sagas.save(saga, tx);
    });
    const evidence = {
      bankId,
      paymentId,
      requestFingerprint: 'b'.repeat(64),
      outcome: 'ACCEPTED',
      recordedAt: new Date().toISOString(),
      settlementId: randomUUID(),
    } as const;
    const eventId = randomUUID();
    const cmd = new ApplyUniversityOutcomeCommand(paymentId, evidence, {
      kind: 'CALLBACK',
      eventId,
    });
    const badOutbox = {
      append: async (...args: Parameters<typeof outbox.append>) => {
        await outbox.append(...args);
        throw new Error('fixture failure after outbox insert');
      },
    };
    const fault = new ApplyUniversityOutcomeHandler(
      payments,
      sagas,
      uow,
      inbox,
      new SagaCommandDispatcher(badOutbox),
      badOutbox,
      bankId,
    );
    await expect(fault.execute(cmd)).rejects.toThrow('fixture failure after outbox insert');
    expect(
      (await payment.query('SELECT event_id FROM university_inbox WHERE event_id=$1', [eventId]))
        .rowCount,
    ).toBe(0);
    expect(
      (
        await payment.query('SELECT id FROM payment_outbox_events WHERE aggregate_id=$1', [
          paymentId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(await payments.findById(paymentId)).toMatchObject({ status: 'AWAITING_UNIVERSITY' });
    const handler = new ApplyUniversityOutcomeHandler(
      payments,
      sagas,
      uow,
      inbox,
      new SagaCommandDispatcher(outbox),
      outbox,
      bankId,
    );
    const wrongWorker = new ApplyUniversityOutcomeCommand(paymentId, evidence, {
      kind: 'WORKER',
      claimToken: randomUUID(),
    });
    await expect(handler.execute(wrongWorker)).resolves.toBe('STALE_CLAIM');
    const byInquiry = new ApplyUniversityOutcomeCommand(paymentId, evidence, {
      kind: 'WORKER',
      claimToken: null,
    });
    const applied = await Promise.all([
      handler.execute(cmd),
      handler.execute(cmd),
      handler.execute(byInquiry),
    ]);
    expect(applied.filter((result) => result === 'APPLIED')).toHaveLength(1);
    expect(applied.every((result) => ['APPLIED', 'REPLAY'].includes(result))).toBe(true);
    const conflict = new ApplyUniversityOutcomeCommand(
      paymentId,
      {
        ...evidence,
        outcome: 'CLOSED',
        recordedAt: deadline.toISOString(),
        code: 'ACCEPTANCE_WINDOW_ELAPSED',
      },
      { kind: 'CALLBACK', eventId },
    );
    await expect(handler.execute(conflict)).resolves.toBe('CONFLICT');
    const { rows } = await payment.query(
      'SELECT event_type FROM payment_outbox_events WHERE correlation_id=$1 OR aggregate_id=$1',
      [paymentId],
    );
    expect(rows.map((row) => row.event_type).sort()).toEqual([
      'account.command.capture-funds.v1',
      'banking.payment.university-confirmed.v1',
    ]);
  });

  it('records PostgreSQL status DAO latency and throughput at two concurrency levels', async () => {
    const payerId = randomUUID();
    const { rows } = await seedPayments(payment, payerId, 4_096);
    await payment.query('ANALYZE payments');
    const dao = new PostgresPaymentStatusDao(payment);
    await Promise.all(rows.slice(0, 64).map((row) => dao.findStatus(payerId, row.id)));
    const samples = [];
    for (const concurrency of [1, 8]) {
      for (let run = 1; run <= 3; run++) {
        const latency: number[] = [];
        const started = performance.now();
        await Promise.all(
          Array.from({ length: concurrency }, async (_, slot) => {
            for (let i = slot; i < 1_024; i += concurrency) {
              const paymentId = rows[(i * 179) % rows.length].id;
              const before = performance.now();
              const result = await dao.findStatus(payerId, paymentId);
              latency.push(performance.now() - before);
              if (result?.paymentId !== paymentId)
                throw new Error('Fixture status read returned wrong payment');
            }
          }),
        );
        const elapsed = performance.now() - started;
        latency.sort((a, b) => a - b);
        const percentile = (fraction: number) =>
          Number(latency[Math.ceil(latency.length * fraction) - 1].toFixed(3));
        samples.push({
          run,
          concurrency,
          p50Ms: percentile(0.5),
          p95Ms: percentile(0.95),
          p99Ms: percentile(0.99),
          requestsPerSec: Math.round((latency.length * 1_000) / elapsed),
        });
      }
    }
    console.log(
      'Payment status DAO samples (milliseconds, requests/second)',
      JSON.stringify(samples),
    );
  });
});

function seedPayments(pool: Pool, payerId: string, count: number) {
  return pool.query<{ id: string }>(
    `INSERT INTO payments (id,payer_id,account_id,obligation_id,obligation_version,amount_vnd,terms_version,recipient_email,status,completed_at)
     SELECT gen_random_uuid(),$1,gen_random_uuid(),gen_random_uuid(),'1',1,'1','perf@example.test','SUCCEEDED',clock_timestamp()
     FROM generate_series(1,$2) RETURNING id`,
    [payerId, count],
  );
}
