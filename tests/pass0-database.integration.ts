import { encodeSagaCommand } from '../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { SagaCommandDispatcher } from '../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { ProcessSagaReplyHandler } from '../apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler';
import type { ParticipantEvidencePort } from '../apps/payment-service/src/payment/application/ports/participant-evidence.port';
import { PaymentSagaReplyConsumer } from '../apps/payment-service/src/payment/infrastructure/messaging/payment-saga-reply.consumer';
import { PostgresSagaReplyUnitOfWork } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-saga-reply.unit-of-work';
import { PostgresObligationGuardRepository } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository';
import {
  prepareUniversityHold,
  acceptedUniversityEvidence,
} from './support/university-evidence-fixture';
import { randomUUID as settlementId } from 'node:crypto';
import { accountSettlementFixture } from './support/account-settlement-fixture';
import { Payment, PaymentSaga, StaleWorkerError } from '../apps/payment-service/src/payment/domain';
import { ApplyUniversityOutcomeHandler } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler';
import { ApplyUniversityOutcomeCommand } from '../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.command';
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
import { ProcessAccountSagaCommandHandler } from '../apps/account-service/src/account/application/commands/process-account-saga-command/process-account-saga-command.handler';
import { PostgresAccountSettlementUnitOfWork } from '../apps/account-service/src/account/infrastructure/persistence/postgres-account-settlement.unit-of-work';
import { PostgresReservationDao } from '../apps/account-service/src/account/infrastructure/persistence/postgres-reservation.dao';
import { AccountCommandConsumer } from '../apps/account-service/src/account/infrastructure/messaging/account-command.consumer';
import type { AccountSettlementUnitOfWork } from '../apps/account-service/src/account/application/ports/account-settlement.port';
import type { LedgerUnitOfWorkPort } from '../apps/ledger-service/src/ledger/application/ports/ledger-unit-of-work.port';
import { ProcessLedgerSagaCommandHandler } from '../apps/ledger-service/src/ledger/application/commands/process-ledger-saga-command/process-ledger-saga-command.handler';
import { PostgresLedgerUnitOfWork } from '../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import { PostgresJournalDao } from '../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-journal.dao';
import { LedgerCommandConsumer } from '../apps/ledger-service/src/ledger/infrastructure/messaging/ledger-command.consumer';
import {
  SAGA_COMMAND_TOPICS,
  sagaReplyEnvelopeSchema,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts/saga-commands';
import {
  computeInboxPayloadHash,
  InboxPayloadConflictError,
} from '@ibanking/runtime/kafka-consumer.runner';
import { formatUtcMicrosecondIso } from '@ibanking/contracts/timestamps';
import { PostgresPaymentStatusDao } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-status.dao';
import {
  CqrsPaymentHistoryRouter,
  CqrsPaymentStatusRouter,
  ProjectionCoverage,
} from '../apps/history-projection-service/src/projection/application/queries/cqrs-read-routers';
import { MongoPaymentStatusDao } from '../apps/history-projection-service/src/projection/infrastructure/persistence/dao/mongo-payment-status.dao';
import { PostgresPaymentHistoryDao } from '../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-history.dao';
import { PostgresReadModelSnapshot } from '../apps/history-projection-service/src/projection/infrastructure/persistence/postgres-read-model-snapshot';
import { ReadModelRebuilderService } from '../apps/history-projection-service/src/projection/infrastructure/persistence/read-model-rebuilder.service';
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
  let ledger: Pool;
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
    await admin.query('CREATE DATABASE pass0_ledger');
    tuition = openPool('pass0_tuition', 'pass0-observer');
    account = openPool('pass0_account', 'pass0-account');
    payment = openPool('pass0_payment', 'pass0-payment');
    ledger = openPool('pass0_ledger', 'pass0-ledger');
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
        ledger,
        'apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
      ),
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
    const reserve = new ReserveFundsHandler(
      accountSettlementFixture(uow, accounts, operations, outbox),
      settlementId,
      () => new Date(),
    );
    const capture = new CaptureReservationHandler(
      accountSettlementFixture(uow, accounts, operations, outbox),
      settlementId,
      () => new Date(),
    );
    expect((await reserve.execute({ accountId: wallet, paymentId, amountVnd: 1n })).result).toBe(
      'SUCCESS',
    );
    expect((await capture.execute({ paymentId, amountVnd: 1n })).result).toBe('SUCCESS');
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

  it('rolls back Account resolution and its reply together, then serializes retried capture', async () => {
    const [payerId, accountId, paymentId] = Array.from({ length: 3 }, () => randomUUID());
    await account.query(
      "INSERT INTO customers (id,username,password_hash,full_name,email,phone) VALUES ($1,'saga-retry-fixture','unused','Fixture','retry@example.test','0')",
      [payerId],
    );
    await account.query(
      "INSERT INTO accounts (id,customer_id,account_number,posted_balance_vnd) VALUES ($1,$2,'saga-retry-fixture',100)",
      [accountId, payerId],
    );
    const uow = new PostgresAccountSettlementUnitOfWork(account);
    const now = () => new Date();
    const consume = (transaction: AccountSettlementUnitOfWork) =>
      new AccountCommandConsumer(
        new ProcessAccountSagaCommandHandler(transaction, randomUUID, now),
      );
    const consumer = consume(uow);
    const reserve: SagaCommandEnvelope = {
      commandType: 'account.command.reserve-funds.v1',
      sagaStep: 'RESERVE',
      commandId: randomUUID(),
      correlationId: paymentId,
      sagaId: paymentId,
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { accountId, paymentId, amountVnd: '90' },
    };
    const holdReplies = await Promise.all([
      consumer.handleCommand(reserve, accountId),
      consumer.handleCommand(reserve, accountId),
    ]);
    expect(holdReplies[0].status).toBe('SUCCESS');
    expect(holdReplies[0]).toEqual(holdReplies[1]);

    const capture: SagaCommandEnvelope = {
      ...reserve,
      commandType: 'account.command.capture-funds.v1',
      sagaStep: 'CAPTURE',
      commandId: randomUUID(),
      payload: { paymentId, amountVnd: '90' },
    };
    const failing = consume({
      transaction: (work) =>
        uow.transaction((tx) =>
          work({
            ...tx,
            inbox: {
              ...tx.inbox,
              async saveAndPublish(commandId, reply) {
                await tx.inbox.saveAndPublish(commandId, reply);
                throw new Error('Account reply transaction interrupted');
              },
            },
          }),
        ),
    });
    await expect(failing.handleCommand(capture, accountId)).rejects.toThrow(
      'Account reply transaction interrupted',
    );
    expect(
      (await account.query('SELECT status FROM fund_reservations WHERE id = $1', [paymentId])).rows,
    ).toEqual([{ status: 'ACTIVE' }]);
    expect(
      (
        await account.query('SELECT event_id FROM consumer_inbox WHERE event_id = $1', [
          capture.commandId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await account.query(
          "SELECT id FROM account_outbox_events WHERE aggregate_id = $1 AND event_type = 'account.reply.capture-funds.v1'",
          [paymentId],
        )
      ).rowCount,
    ).toBe(0);

    const captureReplies = await Promise.all([
      consumer.handleCommand(capture, accountId),
      consumer.handleCommand(capture, accountId),
    ]);
    expect(captureReplies[0].status).toBe('SUCCESS');
    expect(captureReplies[0]).toEqual(captureReplies[1]);
    const captureFingerprint = computeInboxPayloadHash(capture.payload);
    const captureInbox = await account.query(
      `SELECT encode(payload_hash, 'hex') AS legacy_hash, encode(identity_hash, 'hex') AS bound_hash
       FROM consumer_inbox WHERE event_id = $1`,
      [capture.commandId],
    );
    expect(captureInbox.rows).toEqual([
      { legacy_hash: captureFingerprint, bound_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(captureInbox.rows[0].bound_hash).not.toBe(captureFingerprint);
    const differentAccount = randomUUID();
    await expect(consumer.handleCommand(capture, differentAccount)).rejects.toBeInstanceOf(
      InboxPayloadConflictError,
    );
    await account.query('UPDATE consumer_inbox SET identity_hash = NULL WHERE event_id = $1', [
      capture.commandId,
    ]);
    // A v1 inbox matched only the payload. Capture's account comes from the broker key.
    // The new reader must consult the owning reservation even though the old hash matches.
    await expect(consumer.handleCommand(capture, differentAccount)).rejects.toBeInstanceOf(
      InboxPayloadConflictError,
    );
    await expect(consumer.handleCommand(capture, accountId)).resolves.toEqual(captureReplies[0]);
    await expect(
      new PostgresReservationDao(account).findByPaymentId(paymentId),
    ).resolves.toMatchObject({
      reservationId: paymentId,
      accountId,
      amountVnd: 90n,
      status: 'CAPTURED',
      resolvedAtIso: captureReplies[0].payload.capturedAtIso,
      releaseReason: null,
    });
    expect(
      (
        await account.query('SELECT posted_balance_vnd, reserved_vnd FROM accounts WHERE id = $1', [
          accountId,
        ])
      ).rows,
    ).toEqual([{ posted_balance_vnd: '10', reserved_vnd: '0' }]);
    expect(
      (
        await account.query(
          'SELECT type FROM account_operations WHERE payment_id = $1 ORDER BY type',
          [paymentId],
        )
      ).rows,
    ).toEqual([{ type: 'CAPTURE' }, { type: 'RESERVE' }]);
  });

  it('rolls back Ledger journal legs with its reply and serializes concurrent posting retries', async () => {
    const payerAccountId = randomUUID();
    const paymentId = randomUUID();
    const uow = new PostgresLedgerUnitOfWork(ledger);
    const now = () => new Date();
    const consume = (transaction: LedgerUnitOfWorkPort) =>
      new LedgerCommandConsumer(new ProcessLedgerSagaCommandHandler(transaction, randomUUID, now));
    const command: SagaCommandEnvelope = {
      commandType: 'ledger.command.post-journal.v1',
      sagaStep: 'POST_LEDGER',
      commandId: randomUUID(),
      correlationId: paymentId,
      sagaId: paymentId,
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { paymentId, payerAccountId, amountVnd: '90' },
    };
    const failing = consume({
      executeInTransaction: (work) =>
        uow.executeInTransaction((tx) =>
          work({
            ...tx,
            inbox: {
              ...tx.inbox,
              async saveAndPublish(commandId, reply) {
                await tx.inbox.saveAndPublish(commandId, reply);
                throw new Error('Ledger reply transaction interrupted');
              },
            },
          }),
        ),
    });
    await expect(failing.handleCommand(command, paymentId)).rejects.toThrow(
      'Ledger reply transaction interrupted',
    );
    expect(
      (await ledger.query('SELECT id FROM journals WHERE payment_id = $1', [paymentId])).rowCount,
    ).toBe(0);
    expect(
      (
        await ledger.query('SELECT event_id FROM consumer_inbox WHERE event_id = $1', [
          command.commandId,
        ])
      ).rowCount,
    ).toBe(0);

    const consumer = consume(uow);
    const replies = await Promise.all([
      consumer.handleCommand(command, paymentId),
      consumer.handleCommand(command, paymentId),
      consumer.handleCommand({ ...command, commandId: randomUUID() }, paymentId),
    ]);
    expect(replies[0].status).toBe('SUCCESS');
    expect(replies[0]).toEqual(replies[1]);
    const journalFingerprint = computeInboxPayloadHash(command.payload);
    const journalInbox = await ledger.query(
      `SELECT encode(payload_hash, 'hex') AS legacy_hash, encode(identity_hash, 'hex') AS bound_hash
       FROM consumer_inbox WHERE event_id = $1`,
      [command.commandId],
    );
    expect(journalInbox.rows).toEqual([
      { legacy_hash: journalFingerprint, bound_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(journalInbox.rows[0].bound_hash).not.toBe(journalFingerprint);
    const conflictingCommand: SagaCommandEnvelope = {
      ...command,
      payload: { ...command.payload, amountVnd: '91' },
    };
    await expect(consumer.handleCommand(conflictingCommand, paymentId)).rejects.toBeInstanceOf(
      InboxPayloadConflictError,
    );
    await ledger.query('UPDATE consumer_inbox SET identity_hash = NULL WHERE event_id = $1', [
      command.commandId,
    ]);
    await expect(consumer.handleCommand(conflictingCommand, paymentId)).rejects.toBeInstanceOf(
      InboxPayloadConflictError,
    );
    const corruptedLegacyReply = {
      ...replies[0],
      payload: { ...replies[0].payload, journalId: randomUUID() },
    };
    await ledger.query('UPDATE consumer_inbox SET reply_envelope = $2 WHERE event_id = $1', [
      command.commandId,
      JSON.stringify(corruptedLegacyReply),
    ]);
    await expect(consumer.handleCommand(command, paymentId)).rejects.toBeInstanceOf(
      InboxPayloadConflictError,
    );
    await ledger.query('UPDATE consumer_inbox SET reply_envelope = $2 WHERE event_id = $1', [
      command.commandId,
      JSON.stringify(replies[0]),
    ]);
    await expect(consumer.handleCommand(command, paymentId)).resolves.toEqual(replies[0]);
    const journalId = replies[0].payload.journalId;
    expect(replies[2].payload.journalId).toBe(journalId);
    await expect(new PostgresJournalDao(ledger).findByPaymentId(paymentId)).resolves.toMatchObject({
      journalId,
      paymentId,
      operation: 'CAPTURE',
      postedAtIso: replies[0].payload.postedAtIso,
      entries: expect.arrayContaining([
        { accountId: payerAccountId, signedAmountVnd: '-90' },
        { accountId: '00000000-0000-4000-8000-000000000001', signedAmountVnd: '90' },
      ]),
    });
    expect(
      (await ledger.query('SELECT id FROM journals WHERE payment_id = $1', [paymentId])).rows,
    ).toEqual([{ id: journalId }]);
    expect(
      (
        await ledger.query(
          'SELECT signed_amount_vnd FROM journal_entries WHERE journal_id = $1 ORDER BY signed_amount_vnd',
          [journalId],
        )
      ).rows,
    ).toEqual([{ signed_amount_vnd: '-90' }, { signed_amount_vnd: '90' }]);
  });

  it('H1: PostgreSQL serves posted status and history when a real Mongo projection is stale or missing', async () => {
    const mongo = startFixture(
      mongoImage,
      27017,
      ['--tmpfs', '/data/db', '--tmpfs', '/data/configdb'],
      ['mongod', '--replSet', 'rs0', '--bind_ip_all'],
    );
    fixtures.push(mongo);
    const readConfig = loadConfig('history-projection', {
      MONGO_READ_URI: 'mongodb://127.0.0.1:' + mongo.port + '/?directConnection=true',
      MONGO_READ_DB_NAME: 'pass0',
      JWT_SECRET: randomUUID(),
      ACCOUNT_DATABASE_URL: account.options.connectionString,
      PAYMENT_DATABASE_URL: payment.options.connectionString,
      LEDGER_DATABASE_URL: ledger.options.connectionString,
    });
    await waitFor(
      async () => {
        try {
          mongo.exec(
            'mongosh',
            '--quiet',
            '--eval',
            "if (!db.hello().isWritablePrimary) { try { rs.initiate({_id:'rs0', members:[{_id:0,host:'localhost:27017'}]}); } catch (e) { if (e.codeName !== 'AlreadyInitialized') throw e; } } if (!db.hello().isWritablePrimary) quit(1);",
          );
          return true;
        } catch {
          return undefined;
        }
      },
      'MongoDB replica primary',
      15_000,
    );
    readModel = new MongoReadService(readConfig);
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
    const authority = new PostgresPaymentHistoryDao(payment);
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
    const coverage = new ProjectionCoverage(watermarks, {
      findLastSeq: async (id) => BigInt(await authority.findPayerWatermark(id)),
    });
    const history = new CqrsPaymentHistoryRouter(
      new MongoPaymentHistoryDao(readModel),
      {
        async listWithWatermark(id, cursor, limit, filters) {
          const result = await authority.list({
            payerId: id,
            before: cursor ? { sortAt: cursor.postedAt, paymentId: cursor.paymentId } : null,
            limit,
            status: filters?.status,
            studentId: filters?.mssv,
            search: filters?.q,
          });
          return {
            lastSeq: BigInt(result.lastSeq),
            rows: result.rows.map((item) => ({
              paymentId: item.paymentId,
              invoiceId: item.obligationId,
              amountVnd: item.amountVnd,
              postedAt: item.sortAt,
              status: item.status,
            })),
          };
        },
      },
      coverage,
    );
    const ownerStatus = new PostgresPaymentStatusDao(payment);
    const statuses = new CqrsPaymentStatusRouter(
      new MongoPaymentStatusDao(readModel),
      {
        async find(id, paymentId) {
          const status = await ownerStatus.findStatus(id, paymentId);
          if (!status) return null;
          expect(status.status).toBe('SUCCEEDED');
          return {
            paymentId,
            invoiceId: status.invoiceId,
            amountVnd: status.amountVnd,
            status: 'SUCCEEDED',
            createdAt: new Date(status.createdAt),
            completedAt: new Date(status.completedAt!),
            otpExpiresAt: new Date(status.createdAt),
            deliveryStatus: 'UNKNOWN',
          };
        },
      },
      coverage,
    );
    await expect(statuses.find(payerId, row.id)).resolves.toMatchObject({
      paymentId: row.id,
      status: 'SUCCEEDED',
    });
    await expect(history.list(payerId, null, 20)).resolves.toEqual([
      expect.objectContaining({ paymentId: row.id, status: 'SUCCEEDED' }),
    ]);
    await readModel
      .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
      .updateOne({ _id: payerId }, { $set: { maxContiguousSeq: toBsonLong(1n) } });
    await expect(history.list(payerId, null, 20)).resolves.toEqual([
      expect.objectContaining({ paymentId: row.id, status: 'SUCCEEDED' }),
    ]);
    await expect(statuses.find(randomUUID(), row.id)).resolves.toBeNull();

    await new ReadModelRebuilderService(
      new PostgresReadModelSnapshot(readConfig),
      readModel,
    ).rebuild();
    await expect(watermarks.findWatermark(payerId)).resolves.toMatchObject({
      generation: 2,
      maxContiguousSeq: 1n,
    });
    await expect(history.list(payerId, null, 20)).resolves.toEqual([
      expect.objectContaining({
        paymentId: row.id,
        status: 'SUCCEEDED',
        tuitionStatus: null,
        enrichmentSource: 'CONSOLIDATED_MONGO',
      }),
    ]);
  }, 60_000);

  it('pages a payer’s authoritative history through microsecond ties without losing a legacy cursor', async () => {
    const payerId = randomUUID();
    const { rows } = await seedPayments(payment, payerId, 3);
    const [first, second, third] = rows
      .map((row) => row.id)
      .sort()
      .reverse();
    const at = '2026-11-05T00:00:00.123456Z';
    await payment.query(
      "UPDATE payments SET completed_at = $1, student_id = $2, beneficiary_name = 'Snapshot Name' WHERE payer_id = $3",
      [at, 'PASS0001', payerId],
    );
    const dao = new PostgresPaymentHistoryDao(payment);
    const page = await dao.list({
      payerId,
      before: null,
      limit: 1,
      studentId: 'PASS0001',
      search: 'sNaPsHoT',
    });
    expect(page.rows.map((row) => [row.paymentId, row.sortAt])).toEqual([[first, at]]);
    const next = await dao.list({
      payerId,
      before: { sortAt: '2026-11-05T00:00:00.120000Z', paymentId: first! },
      limit: 2,
      status: 'SUCCEEDED',
      studentId: 'PASS0001',
      search: 'sNaPsHoT',
    });
    expect(next.rows.map((row) => row.paymentId)).toEqual([second, third]);
    expect(next.rows[0]?.beneficiaryName).toBe('Snapshot Name');
    await expect(dao.list({ payerId, before: null, limit: 20, search: 'Name%' })).resolves.toEqual({
      rows: [],
      lastSeq: '0',
    });
    await expect(
      dao.list({ payerId, before: null, limit: 20, studentId: 'PASS0002' }),
    ).resolves.toEqual({ rows: [], lastSeq: '0' });
    await expect(dao.list({ payerId, before: null, limit: 20, status: 'FAILED' })).resolves.toEqual(
      { rows: [], lastSeq: '0' },
    );
  });

  it('serializes simultaneous University evidence and rolls back inbox and intent on write failure', async () => {
    const paymentId = randomUUID();
    const obligationId = randomUUID();
    const deadline = new Date(Date.now() + 60_000);
    const aggregate = Payment.create({
      createdAt: new Date(),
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
      now: new Date(),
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
      new SagaCommandDispatcher(badOutbox, encodeSagaCommand),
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
      new SagaCommandDispatcher(outbox, encodeSagaCommand),
      outbox,
      bankId,
    );
    const wrongWorker = new ApplyUniversityOutcomeCommand(paymentId, evidence, {
      kind: 'WORKER',
      version: saga.version,
      claimToken: randomUUID(),
    });
    await expect(handler.execute(wrongWorker)).resolves.toBe('STALE_CLAIM');
    const token = randomUUID();
    const expiredWorker = await sagas.tryClaimById(paymentId, token, 30000);
    expect(expiredWorker?.claimToken).toBe(token);
    await payment.query(
      "UPDATE payment_sagas SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [paymentId],
    );
    await expect(
      handler.execute(
        new ApplyUniversityOutcomeCommand(paymentId, evidence, {
          kind: 'WORKER',
          claimToken: token,
          version: expiredWorker!.version,
        }),
      ),
    ).resolves.toBe('STALE_CLAIM');
    expect((await payments.findById(paymentId))?.outcomeEvidence).toBeNull();
    const byInquiry = new ApplyUniversityOutcomeCommand(paymentId, evidence, {
      kind: 'EXPORT_RECOVERY',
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

  it('requires committed owner effects and replays a journal reply after Payment rolls back', async () => {
    const id = randomUUID();
    const payments = new PostgresPaymentRepository(payment);
    const sagas = new PostgresPaymentSagaRepository(payment);
    const uow = new PostgresPaymentUnitOfWork(payment);
    const guards = new PostgresObligationGuardRepository(payment);
    const outbox = new PostgresPaymentOutboxRepository();
    const accountId = randomUUID();
    const payerId = randomUUID();
    await account.query(
      `INSERT INTO customers (id,username,password_hash,full_name,email,phone)
       VALUES ($1,'owner-proof-fixture','unused','Fixture','proof@example.test','0')`,
      [payerId],
    );
    await account.query(
      `INSERT INTO accounts (id,customer_id,account_number,posted_balance_vnd)
       VALUES ($1,$2,'owner-proof-fixture',200)`,
      [accountId, payerId],
    );
    const aggregate = Payment.create({
      createdAt: new Date(),
      id,
      payerId,
      accountId,
      obligationId: randomUUID(),
      obligationVersion: '1',
      amountVnd: 100n,
      termsVersion: '1',
      recipientEmail: 'fixture@example.test',
    });
    prepareUniversityHold(aggregate, bankId);
    expect(
      aggregate.recordUniversityEvidence(
        acceptedUniversityEvidence(aggregate, bankId),
        bankId,
        true,
      ),
    ).toBe('APPLIED');
    const saga = PaymentSaga.create({
      now: new Date(),
      id,
      payload: {},
      initialStep: 'AWAITING_LEDGER_REPLY',
    });
    const commandId = randomUUID();
    saga.recordDispatchedCommand(commandId, new Date());
    await uow.transaction(async (tx) => {
      await payments.save(aggregate, tx);
      await sagas.save(saga, tx);
      expect(await guards.claim(aggregate.obligationId, id, tx)).toBe(true);
    });
    const accountConsumer = new AccountCommandConsumer(
      new ProcessAccountSagaCommandHandler(
        new PostgresAccountSettlementUnitOfWork(account),
        randomUUID,
        () => new Date(),
      ),
    );
    const ledgerConsumer = new LedgerCommandConsumer(
      new ProcessLedgerSagaCommandHandler(
        new PostgresLedgerUnitOfWork(ledger),
        randomUUID,
        () => new Date(),
      ),
    );
    const legacyReserve: SagaCommandEnvelope = {
      commandId: randomUUID(),
      sagaId: id,
      correlationId: id,
      timestamp: formatUtcMicrosecondIso(new Date()),
      sagaStep: 'RESERVE',
      commandType: 'account.command.reserve-funds.v1',
      payload: { accountId, paymentId: id, amountVnd: '100' },
    };
    await expect(accountConsumer.handleCommand(legacyReserve, accountId)).resolves.toMatchObject({
      status: 'SUCCESS',
    });
    // Simulate a historical POST_LEDGER command queued before the debit was proven.
    const reply = await ledgerConsumer.handleCommand(
      {
        ...legacyReserve,
        commandId,
        sagaStep: 'POST_LEDGER',
        commandType: 'ledger.command.post-journal.v1',
        payload: { payerAccountId: accountId, paymentId: id, amountVnd: '100' },
      },
      id,
    );
    expect(reply.status).toBe('SUCCESS');

    const journalDao = new PostgresJournalDao(ledger);
    const reservationDao = new PostgresReservationDao(account);
    const owners: ParticipantEvidencePort = {
      inquire: async (paymentId, step) => {
        if (step === 'POST_LEDGER') {
          const journal = await journalDao.findByPaymentId(paymentId);
          return (
            journal && {
              kind: 'JOURNAL',
              paymentId: journal.paymentId,
              journalId: journal.journalId,
              operation: journal.operation,
              entries: journal.entries.map((entry) => ({
                accountId: entry.accountId,
                amountVnd: BigInt(entry.signedAmountVnd),
              })),
            }
          );
        }
        const reservation = await reservationDao.findByPaymentId(paymentId);
        return (
          reservation && {
            kind: 'RESERVATION',
            paymentId: reservation.reservationId,
            accountId: reservation.accountId,
            amountVnd: reservation.amountVnd,
            status: reservation.status,
          }
        );
      },
    };
    const failingOutbox = {
      append: async (...args: Parameters<typeof outbox.append>) => {
        await outbox.append(...args);
        throw Error('Payment receipt failed before commit');
      },
    };
    const consumer = (output: Pick<typeof outbox, 'append'>) =>
      new PaymentSagaReplyConsumer(
        new ProcessSagaReplyHandler(
          new PostgresSagaReplyUnitOfWork(uow, payments, sagas, guards, output),
          owners,
          bankId,
          60,
          () => 'a'.repeat(64),
          encodeSagaCommand,
        ),
      );
    const readReply = (target: PaymentSagaReplyConsumer, envelope: SagaReplyEnvelope) =>
      target.handleReply(sagaReplyEnvelopeSchema.parse(envelope), {
        key: id,
        topic: SAGA_COMMAND_TOPICS.LEDGER_REPLIES,
      });
    const normal = consumer(outbox);
    const journal = await journalDao.findByPaymentId(id);
    expect(journal?.journalId).toBe(reply.payload.journalId);
    expect((await reservationDao.findByPaymentId(id))?.status).toBe('ACTIVE');
    await expect(readReply(normal, reply)).resolves.toBe(false);
    expect((await payments.findById(id))?.status).toBe('PROCESSING');
    expect(await guards.findByObligationId(aggregate.obligationId)).toBe(id);

    await expect(
      accountConsumer.handleCommand(
        {
          ...legacyReserve,
          commandId: randomUUID(),
          sagaStep: 'CAPTURE',
          commandType: 'account.command.capture-funds.v1',
          payload: { paymentId: id, amountVnd: '100' },
        },
        accountId,
      ),
    ).resolves.toMatchObject({ status: 'SUCCESS' });
    expect((await reservationDao.findByPaymentId(id))?.status).toBe('CAPTURED');

    await expect(readReply(normal, { ...reply, commandId: randomUUID() })).resolves.toBe(true);
    const wrongJournal = { ...reply, payload: { ...reply.payload, journalId: randomUUID() } };
    await expect(readReply(normal, wrongJournal)).resolves.toBe(false);
    expect(
      (
        await payment.query('SELECT event_id FROM settlement_quarantine WHERE event_id=$1', [
          reply.replyId,
        ])
      ).rowCount,
    ).toBe(2);

    await expect(readReply(consumer(failingOutbox), reply)).rejects.toThrow('before commit');
    expect((await payments.findById(id))?.status).toBe('PROCESSING');
    expect((await sagas.findById(id))?.activeCommandId).toBe(commandId);
    expect(
      (
        await payment.query('SELECT event_id FROM consumer_inbox WHERE event_id=$1', [
          reply.replyId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      (await payment.query('SELECT id FROM payment_outbox_events WHERE aggregate_id=$1', [id]))
        .rowCount,
    ).toBe(0);
    await expect(journalDao.findByPaymentId(id)).resolves.toEqual(journal);
    expect((await reservationDao.findByPaymentId(id))?.status).toBe('CAPTURED');

    await expect(
      Promise.all([readReply(normal, reply), readReply(normal, reply)]),
    ).resolves.toEqual([true, true]);
    expect((await payments.findById(id))?.status).toBe('SUCCEEDED');
    expect((await sagas.findById(id))?.activeCommandId).toBeNull();
    expect(await guards.findByObligationId(aggregate.obligationId)).toBe(id);
    const { rows } = await payment.query(
      'SELECT event_type FROM payment_outbox_events WHERE aggregate_id=$1 ORDER BY event_type',
      [id],
    );
    expect(rows.map(({ event_type }) => event_type)).toEqual([
      'banking.email.receipt-requested.v1',
      'banking.payment.captured.v1',
    ]);
    expect(
      (
        await payment.query('SELECT event_id FROM consumer_inbox WHERE event_id=$1', [
          reply.replyId,
        ])
      ).rowCount,
    ).toBe(1);
    await expect(journalDao.findByPaymentId(id)).resolves.toEqual(journal);
  });

  it('rolls back a stale worker command after a replacement claims the expired lease', async () => {
    const id = randomUUID();
    const payments = new PostgresPaymentRepository(payment);
    const sagas = new PostgresPaymentSagaRepository(payment);
    const uow = new PostgresPaymentUnitOfWork(payment);
    const dispatcher = new SagaCommandDispatcher(
      new PostgresPaymentOutboxRepository(),
      encodeSagaCommand,
    );
    const aggregate = Payment.create({
      createdAt: new Date(),
      id,
      payerId: randomUUID(),
      accountId: randomUUID(),
      obligationId: randomUUID(),
      obligationVersion: '1',
      amountVnd: 100n,
      termsVersion: '1',
      recipientEmail: 'lease@example.test',
    });
    aggregate.markProcessing();
    const {
      rows: [{ now }],
    } = await payment.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    const saga = PaymentSaga.create({
      id,
      payload: {},
      initialStep: 'AWAITING_RESERVE_REPLY',
      now,
    });
    await uow.transaction(async (tx) => {
      await payments.save(aggregate, tx);
      await sagas.save(saga, tx);
    });

    const firstToken = randomUUID();
    const replacementToken = randomUUID();
    const stale = await sagas.tryClaimById(id, firstToken, 30_000);
    expect(stale?.heldClaimToken).toBe(firstToken);
    await expect(sagas.tryClaimById(id, replacementToken, 30_000)).resolves.toBeNull();
    const expired = await payment.query(
      `UPDATE payment_sagas SET lease_until=clock_timestamp() - interval '1 millisecond'
       WHERE id=$1 AND claim_token=$2`,
      [id, firstToken],
    );
    expect(expired.rowCount).toBe(1);
    const replacement = await sagas.tryClaimById(id, replacementToken, 30_000);
    expect(replacement?.heldClaimToken).toBe(replacementToken);
    expect(replacement!.version).toBeGreaterThan(stale!.version);

    const dispatch = (owner: PaymentSaga) =>
      uow.transaction(async (tx) => {
        const commandId = await dispatcher.dispatch(
          aggregate,
          owner,
          { step: 'RESERVE', ttlSeconds: 900 },
          await sagas.now(tx),
          tx,
        );
        await sagas.updateClaimed(owner, tx);
        return commandId;
      });
    await expect(dispatch(stale!)).rejects.toBeInstanceOf(StaleWorkerError);
    expect(
      (await payment.query('SELECT id FROM payment_outbox_events WHERE aggregate_id=$1', [id]))
        .rowCount,
    ).toBe(0);
    expect((await sagas.findById(id))?.heldClaimToken).toBe(replacementToken);

    const commandId = await dispatch(replacement!);
    expect((await sagas.findById(id))?.activeCommandId).toBe(commandId);
    const { rows } = await payment.query(
      `SELECT event_type,payload->>'commandId' AS command_id FROM payment_outbox_events WHERE aggregate_id=$1`,
      [id],
    );
    expect(rows).toEqual([
      { event_type: 'account.command.reserve-funds.v1', command_id: commandId },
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
