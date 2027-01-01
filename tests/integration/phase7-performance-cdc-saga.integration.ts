import { randomUUID as settlementId } from 'node:crypto';
import * as path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { KAFKA_TOPICS, uuidv7 } from '@ibanking/contracts';
import { runSqlMigrations } from '@ibanking/runtime';
import { Journal } from '../../apps/ledger-service/src/ledger/domain/entities/journal.entity';
import { PostgresJournalRepository } from '../../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-journal.repository';
import { PostgresLedgerAccountRepository } from '../../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger-account.repository';
import { PostCaptureJournalHandler } from '../../apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import { PostgresLedgerUnitOfWork } from '../../apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import { Payment, PaymentSaga } from '../../apps/payment-service/src/payment/domain';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { PostgresSagaWakeUpAdapter } from '../../apps/payment-service/src/payment/infrastructure/messaging/postgres-saga-wakeup.adapter';
import { PaymentSagaRunner } from '../../apps/payment-service/src/payment/infrastructure/workers/payment-saga.runner';
import type { PaymentSagaOrchestrator } from '../../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
import type { UniversityDispatchRunner } from '../../apps/payment-service/src/payment/application/saga/university-dispatch.runner';

const PG_HOST = process.env.INTEGRATION_PG_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.INTEGRATION_PG_PORT ?? 5433);

describe('Phase 7 Real PostgreSQL Performance, N+1 Elimination, Wake-Up & Bulkhead Integration Suite', () => {
  let ledgerPool: Pool;
  let paymentPool: Pool;

  beforeAll(async () => {
    ledgerPool = new Pool({
      connectionString: `postgresql://ledger_user:ledger_password@${PG_HOST}:${PG_PORT}/ledger_db`,
      max: 10,
    });
    paymentPool = new Pool({
      connectionString: `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`,
      max: 15,
    });

    await runSqlMigrations(
      ledgerPool,
      path.resolve(
        process.cwd(),
        'apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
      ),
    );
    await runSqlMigrations(
      paymentPool,
      path.resolve(
        process.cwd(),
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    );
  });

  afterAll(async () => {
    await Promise.all([ledgerPool.end(), paymentPool.end()]);
  });

  it('1. Ledger PostgresJournalRepository.save() & findByPaymentId() execute in 1 SQL round-trip each (eliminates N+1 inserts)', async () => {
    PostgresLedgerAccountRepository.clearCache();
    const uow = new PostgresLedgerUnitOfWork(ledgerPool);
    const handler = new PostCaptureJournalHandler(uow, settlementId, () => new Date());
    const paymentId = uuidv7();
    const payerAccountId = uuidv7();

    // Warm clearing account cache once
    await handler.execute({ paymentId: uuidv7(), payerAccountId: uuidv7(), amountVnd: 100_000n });

    // Count exact SQL queries on hot-path journal save + reload
    const client = await ledgerPool.connect();
    let saveQueries = 0;
    let readQueries = 0;
    try {
      const origQuery = client.query.bind(client);
      const countingClient = new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'query') {
            return (...args: unknown[]) => {
              const sql = String(args[0] ?? '');
              if (sql.includes('INSERT INTO journals')) saveQueries++;
              if (sql.includes('FROM journals j')) readQueries++;
              return (origQuery as (...a: unknown[]) => unknown)(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      await client.query('BEGIN');
      const repo = new PostgresJournalRepository(countingClient);
      const journal = Journal.createCapture({
        id: uuidv7(),
        paymentId,
        payerAccountId,
        clearingAccountId: '00000000-0000-4000-8000-000000000001',
        amountVnd: 500_000n,
      });

      const created = await repo.save(journal);
      expect(created).toBe(true);
      expect(saveQueries).toBe(1);

      // Duplicate insert returns false in 1 query without touching journal_entries
      const dup = await repo.save(journal);
      expect(dup).toBe(false);
      expect(saveQueries).toBe(2);

      const loaded = await repo.findByPaymentId(paymentId);
      expect(readQueries).toBe(1);
      expect(loaded?.entries).toHaveLength(2);
      expect(loaded?.isBalanced()).toBe(true);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('2. PaymentSagaRepository.persistSteps() batches multi-step upserts in 1 UNNEST query & findByIdForUpdate() loads steps in 1 query', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const outboxRepo = new PostgresPaymentOutboxRepository();

    const paymentId = uuidv7();
    const payerId = uuidv7();
    const payment = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId,
      accountId: uuidv7(),
      obligationId: uuidv7(),
      obligationVersion: '2026.1',
      studentId: 'STD_PERF_01',
      amountVnd: 1_000_000n,
      termsVersion: '2026.1',
      recipientEmail: 'perf@example.test',
      otpExpiresAt: new Date(Date.now() + 300_000),
    });

    const saga = PaymentSaga.create({
      now: new Date(),
      id: paymentId,
      payload: {},
      initialStatus: 'RUNNING',
    });
    saga.transitionTo('AWAITING_RESERVE_REPLY', undefined, new Date());
    saga.transitionTo('DISPATCH_UNIVERSITY', undefined, new Date());
    saga.transitionTo('AWAIT_UNIVERSITY', undefined, new Date());
    saga.transitionTo('CAPTURE_ACCOUNT', undefined, new Date());
    // 4 stepHistory records -> must persist in 1 UNNEST statement, NOT 4 loop queries!

    const client = await paymentPool.connect();
    let stepInsertCount = 0;
    let sagaReadCount = 0;
    let outboxQueryCount = 0;
    try {
      const origQuery = client.query.bind(client);
      const countingClient = new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'query') {
            return (...args: unknown[]) => {
              const sql = String(args[0] ?? '');
              if (sql.includes('INSERT INTO payment_saga_steps')) stepInsertCount++;
              if (sql.includes('FROM payment_sagas s')) sagaReadCount++;
              if (sql.includes('payment_outbox_events')) outboxQueryCount++;
              return (origQuery as (...a: unknown[]) => unknown)(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      await client.query('BEGIN');
      await paymentRepo.save(payment, countingClient);
      await sagaRepo.save(saga, countingClient);
      expect(stepInsertCount).toBe(1);

      const locked = await sagaRepo.findByIdForUpdate(paymentId, countingClient);
      expect(sagaReadCount).toBe(1);
      expect(locked?.stepHistory).toHaveLength(4);

      // Single-CTE watermark + outbox insert
      await outboxRepo.append(
        {
          aggregateType: 'Payment',
          aggregateId: paymentId,
          aggregateVersion: 1,
          payerId,
          eventType: 'banking.payment.initiated.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payerId,
          payload: { paymentId },
        },
        countingClient,
      );
      expect(outboxQueryCount).toBe(1);
      await client.query('COMMIT');
    } finally {
      client.release();
      await paymentPool.query(`DELETE FROM payment_outbox_events WHERE aggregate_id = $1`, [
        paymentId,
      ]);
      await paymentPool.query(`DELETE FROM payment_sagas WHERE id = $1`, [paymentId]);
      await paymentPool.query(`DELETE FROM payments WHERE id = $1`, [paymentId]);
    }
  });

  it('3. Cross-replica PostgreSQL LISTEN/NOTIFY wakes PaymentSagaRunner immediately and dual-pool bulkhead isolates University HTTP steps', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const uow = new PostgresPaymentUnitOfWork(paymentPool);

    // Separate producer & listener wake-up adapters simulating 2 distinct payment-service replicas
    const replicaA = new PostgresSagaWakeUpAdapter(paymentPool);
    const replicaB = new PostgresSagaWakeUpAdapter(paymentPool);

    const uniId1 = uuidv7();
    const uniId2 = uuidv7();
    const genId1 = uuidv7();
    const createdIds = [uniId1, uniId2, genId1];

    const seedSaga = async (id: string, step: 'REVALIDATE' | 'DISPATCH_UNIVERSITY') => {
      await uow.transaction(async (tx) => {
        const p = Payment.create({
          createdAt: new Date(),
          id,
          payerId: uuidv7(),
          accountId: uuidv7(),
          obligationId: uuidv7(),
          obligationVersion: '2026.1',
          studentId: 'STD_BH_01',
          amountVnd: 500_000n,
          termsVersion: '2026.1',
          recipientEmail: 'bh@example.test',
          otpExpiresAt: new Date(Date.now() + 300_000),
        });
        await paymentRepo.save(p, tx);
        const s = PaymentSaga.create({
          now: new Date(),
          id,
          payload: {},
          initialStep: step,
          initialStatus: 'RUNNING',
        });
        await sagaRepo.save(s, tx);
      });
    };

    let releaseSlowUni!: () => void;
    const slowUniGate = new Promise<void>((r) => {
      releaseSlowUni = r;
    });
    const generalExecuted: string[] = [];
    const universityStarted: string[] = [];
    let maxUniConcurrent = 0;
    let activeUni = 0;

    const mockOrchestrator = {
      executeStepWithSaga: vi.fn(async (s: PaymentSaga) => {
        generalExecuted.push(s.id);
        await uow.transaction(async (tx) => {
          s.complete(await sagaRepo.now(tx));
          await sagaRepo.updateClaimed(s, tx);
        });
        return true;
      }),
    } as unknown as PaymentSagaOrchestrator;

    const mockUniRunner = {
      dispatchSaga: vi.fn(async (s: PaymentSaga) => {
        universityStarted.push(s.id);
        activeUni++;
        maxUniConcurrent = Math.max(maxUniConcurrent, activeUni);
        await slowUniGate;
        activeUni--;
        await uow.transaction(async (tx) => {
          s.complete(await sagaRepo.now(tx));
          await sagaRepo.updateClaimed(s, tx);
        });
        return true;
      }),
    } as unknown as UniversityDispatchRunner;

    // Very long recovery poll (30s) proves wake-up comes strictly from PG LISTEN/NOTIFY, NOT polling!
    const runner = new PaymentSagaRunner(sagaRepo, mockOrchestrator, mockUniRunner, {
      pollIntervalMs: 30_000,
      leaseDurationMs: 15_000,
      generalConcurrency: 4,
      universityConcurrency: 1,
      wakeUpListener: replicaB,
    });

    try {
      runner.start();
      // Give PG LISTEN a moment to establish before seeding
      await new Promise((r) => setTimeout(r, 200));

      await seedSaga(uniId1, 'DISPATCH_UNIVERSITY');
      await seedSaga(uniId2, 'DISPATCH_UNIVERSITY');
      replicaA.notifyRunnable('university', uniId1);

      // Wait for university bulkhead slot (cap=1) to saturate on uniId1
      const uniDeadline = Date.now() + 3000;
      while (universityStarted.length === 0 && Date.now() < uniDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(universityStarted).toHaveLength(1);
      expect(maxUniConcurrent).toBe(1);

      // Seed a general step while University bulkhead is completely blocked, and notify from Replica A -> Replica B
      const tNotify = Date.now();
      await seedSaga(genId1, 'REVALIDATE');
      replicaA.notifyRunnable('general', genId1);

      const genDeadline = Date.now() + 3000;
      while (!generalExecuted.includes(genId1) && Date.now() < genDeadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const wakeLatencyMs = Date.now() - tNotify;
      expect(generalExecuted).toContain(genId1);
      expect(wakeLatencyMs).toBeLessThan(2000); // Proves instant LISTEN/NOTIFY wake-up vs 30s recovery poll!
      expect(maxUniConcurrent).toBe(1);

      // Release slow University call -> second university saga drains cleanly
      releaseSlowUni();
      const drainDeadline = Date.now() + 3000;
      while (universityStarted.length < 2 && Date.now() < drainDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(universityStarted).toHaveLength(2);
      expect(maxUniConcurrent).toBe(1);
    } finally {
      releaseSlowUni();
      await runner.stop();
      await replicaA.stop();
      await paymentPool.query(`DELETE FROM payment_sagas WHERE id = ANY($1::uuid[])`, [createdIds]);
      await paymentPool.query(`DELETE FROM payments WHERE id = ANY($1::uuid[])`, [createdIds]);
    }
  });
});
