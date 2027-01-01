import { encodeSagaCommand } from '../../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { SagaCommandDispatcher } from '../../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresObligationGuardRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sagaCommandEnvelopeSchema } from '@ibanking/contracts';
import { runSqlMigrations } from '@ibanking/runtime';
import {
  Payment,
  PaymentSaga,
  type SagaStepName,
} from '../../apps/payment-service/src/payment/domain';
import { PaymentSagaOrchestrator } from '../../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
import type { PaymentOutboxPort } from '../../apps/payment-service/src/payment/application/ports/payment.ports';
import {
  acceptedUniversityEvidence,
  participantOwnerFixture,
  prepareUniversityHold,
  testCaptureJournal,
} from '../support/university-evidence-fixture';
const pool = new Pool({
  host: process.env.PG_TEST_HOST ?? '127.0.0.1',
  port: Number(process.env.PG_TEST_PORT ?? 5433),
  user: 'payment_user',
  password: 'payment_password',
  database: 'payment_db',
});
const payments = new PostgresPaymentRepository(pool);
const sagas = new PostgresPaymentSagaRepository(pool);
const outbox = new PostgresPaymentOutboxRepository();
const guards = new PostgresObligationGuardRepository(pool);
const uow = new PostgresPaymentUnitOfWork(pool);
const bank = 'test-bank';

beforeAll(async () => {
  await runSqlMigrations(
    pool,
    'apps/payment-service/src/payment/infrastructure/persistence/migrations',
  );
});
afterAll(async () => {
  await pool.end();
});

async function seed(initialStep: SagaStepName = 'REVALIDATE', accepted = false) {
  const now = await sagas.now();
  const payment = Payment.create({
    id: randomUUID(),
    createdAt: now,
    payerId: randomUUID(),
    accountId: randomUUID(),
    studentId: 'SV-200',
    obligationId: randomUUID(),
    obligationVersion: 'v1',
    amountVnd: 2000000n,
    termsVersion: 'v1',
    recipientEmail: 'payer@example.com',
  });
  payment.markProcessing();
  if (accepted) {
    prepareUniversityHold(payment, bank);
    expect(
      payment.recordUniversityEvidence(acceptedUniversityEvidence(payment, bank), bank, true),
    ).toBe('APPLIED');
  }
  await uow.transaction(async (tx) => {
    await payments.save(payment, tx);
    if (accepted) await guards.claim(payment.obligationId, payment.id, tx);
    await sagas.save(
      PaymentSaga.create({
        id: payment.id,
        now,
        initialStep,
        initialStatus: 'RUNNING',
        payload: {},
      }),
      tx,
    );
  });
  return payment;
}

async function claim(id: string) {
  const result = await sagas.tryClaimById(id, randomUUID(), 30000);
  if (!result) throw new Error('Expected runnable saga');
  return result;
}

function worker(
  payment: Payment,
  options: {
    events?: PaymentOutboxPort;
    duringLookup?: () => Promise<void>;
    owners?: ReturnType<typeof participantOwnerFixture>;
  } = {},
) {
  const events = options.events ?? outbox;
  return new PaymentSagaOrchestrator(
    payments,
    guards,
    sagas,
    events,
    uow,
    {
      lookupObligation: async (obligationId) => {
        await options.duringLookup?.();
        return {
          kind: 'found',
          obligation: {
            obligationId,
            amountVnd: payment.amountVnd,
            version: payment.obligationVersion,
            status: 'OPEN',
          },
        };
      },
    },
    bank,
    900,
    new SagaCommandDispatcher(events, encodeSagaCommand),
    20,
    options.owners ?? participantOwnerFixture(payment),
  );
}

async function effects(id: string) {
  const result = await pool.query(
    'SELECT event_type,payload FROM payment_outbox_events WHERE aggregate_id=$1 ORDER BY event_type',
    [id],
  );
  const guard = await pool.query('SELECT payment_id FROM obligation_guards WHERE payment_id=$1', [
    id,
  ]);
  return { events: result.rows, guards: guard.rowCount };
}
async function due(id: string) {
  await pool.query(
    "UPDATE payment_sagas SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [id],
  );
}

describe('Payment recovery against PostgreSQL', () => {
  it('recovers a disconnected PostgreSQL session without inheriting its uncommitted effects', async () => {
    const p = await seed();
    const abandoned = await claim(p.id);
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      await payments.findByIdForUpdate(p.id, tx);
      const locked = await sagas.findByIdForUpdate(p.id, tx);
      const now = await sagas.now(tx);
      expect(locked?.ownsClaim(abandoned.claimToken, abandoned.version, now)).toBe(true);
      expect(await guards.claim(p.obligationId, p.id, tx)).toBe(true);
      locked!.prepareParticipantStep(p, bank, null, now);
      await new SagaCommandDispatcher(outbox, encodeSagaCommand).dispatch(
        p,
        locked!,
        { step: 'RESERVE', ttlSeconds: 900 },
        now,
        tx,
      );
      await sagas.updateClaimed(locked!, tx);
      // Drop the socket with the guard, command and transition still uncommitted.
    } finally {
      tx.release(true);
    }
    expect(await sagas.tryClaimById(p.id, randomUUID(), 30000)).toBeNull();
    const expired = await pool.query(
      "UPDATE payment_sagas SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1 AND claim_token=$2",
      [p.id, abandoned.claimToken],
    );
    expect(expired.rowCount).toBe(1);
    expect(await effects(p.id)).toEqual({ events: [], guards: 0 });
    expect(await worker(p).executeStepWithSaga(abandoned)).toBe(false);
    expect(await worker(p).executeStepWithSaga(await claim(p.id))).toBe(true);
    const result = await effects(p.id);
    expect(result.events).toHaveLength(1);
    expect(result.guards).toBe(1);
  });

  it('rolls back an expired worker even when the token still matches at the last write', async () => {
    const p = await seed();
    const original = await claim(p.id);
    let appended = false;
    const events: PaymentOutboxPort = {
      append: async (event, tx) => {
        await outbox.append(event, tx as PoolClient);
        appended = true;
        await (tx as PoolClient).query(
          "UPDATE payment_sagas SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
          [p.id],
        );
      },
    };
    expect(await worker(p, { events }).executeStepWithSaga(original)).toBe(false);
    expect(appended).toBe(true);
    expect(await effects(p.id)).toEqual({ events: [], guards: 0 });
    expect(await sagas.findById(p.id)).toMatchObject({
      claimToken: original.claimToken,
      version: original.version,
      activeCommandId: null,
    });
  });

  it.each([false, true])(
    'fences a displaced lookup on success or exception (exception %s)',
    async (fails) => {
      const p = await seed();
      const old = await claim(p.id);
      let replacement!: PaymentSaga;
      const duringLookup = async () => {
        await pool.query(
          "UPDATE payment_sagas SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
          [p.id],
        );
        replacement = await claim(p.id);
        if (fails) throw new Error('lost response');
      };
      expect(await worker(p, { duringLookup }).executeStepWithSaga(old)).toBe(false);
      expect(await effects(p.id)).toEqual({ events: [], guards: 0 });
      expect(await sagas.findById(p.id)).toMatchObject({
        claimToken: replacement.claimToken,
        version: replacement.version,
      });
      expect(await worker(p).executeStepWithSaga(replacement)).toBe(true);
      expect((await effects(p.id)).events).toHaveLength(1);
    },
  );

  it('recovers from an interrupted outbox write and resends a lost command under the original identity', async () => {
    const p = await seed();
    let interrupted = false;
    const events: PaymentOutboxPort = {
      append: async (event, tx) => {
        await outbox.append(event, tx as PoolClient);
        interrupted = true;
        throw new Error('interrupt after INSERT');
      },
    };
    expect(await worker(p, { events }).executeStepWithSaga(await claim(p.id))).toBe(false);
    expect(interrupted).toBe(true);
    expect(await effects(p.id)).toEqual({ events: [], guards: 0 });
    expect(await sagas.findById(p.id)).toMatchObject({
      currentStep: 'REVALIDATE',
      claimToken: null,
      activeCommandId: null,
    });
    await due(p.id);
    expect(await worker(p).executeStepWithSaga(await claim(p.id))).toBe(true);
    const first = await sagas.findById(p.id);
    expect(first?.activeCommandId).toBeTruthy();
    expect(first?.updatedAt).toEqual(first?.commandDispatchedAt);
    expect(first!.nextAttemptAt.getTime() - first!.updatedAt.getTime()).toBe(15000);
    await due(p.id);
    expect(await worker(p).executeStepWithSaga(await claim(p.id))).toBe(true);
    const result = await effects(p.id);
    expect(result.guards).toBe(1);
    expect(
      result.events.map((row) => sagaCommandEnvelopeSchema.parse(row.payload).commandId),
    ).toEqual([first!.activeCommandId, first!.activeCommandId]);
  });

  it.each(['CAPTURE_ACCOUNT', 'COMPENSATE_RELEASE', 'POST_LEDGER', 'FINALIZATION'] as const)(
    'stalls %s with absent or mismatched proof',
    async (step) => {
      const accepted = step === 'POST_LEDGER' || step === 'FINALIZATION';
      const p = await seed(step, accepted);
      const owners = participantOwnerFixture(p);
      const before = p.status;
      const original = owners.inquire;
      owners.inquire = async (id, action) =>
        action === 'POST_LEDGER'
          ? { ...testCaptureJournal(p), paymentId: randomUUID() }
          : step === 'POST_LEDGER'
            ? null
            : original(id, action);
      expect(await worker(p, { owners }).executeStepWithSaga(await claim(p.id))).toBe(false);
      expect(await sagas.findById(p.id)).toMatchObject({ status: 'STALLED', claimToken: null });
      expect((await payments.findById(p.id))?.status).toBe(before);
      expect(await effects(p.id)).toEqual({ events: [], guards: accepted ? 1 : 0 });
    },
  );

  it('commits a single legacy finalization and receipt under concurrent recovery', async () => {
    const p = await seed('FINALIZATION', true);
    const token = await claim(p.id);
    const results = await Promise.all([
      worker(p).executeStepWithSaga(token),
      worker(p).executeStepWithSaga(token),
    ]);
    expect(results.sort()).toEqual([false, true]);
    const persisted = await payments.findById(p.id);
    expect(persisted?.status).toBe('SUCCEEDED');
    expect(await sagas.findById(p.id)).toMatchObject({
      status: 'COMPLETED',
      updatedAt: persisted?.completedAt,
    });
    const result = await effects(p.id);
    expect(result.guards).toBe(1);
    expect(result.events.map((row) => row.event_type)).toEqual([
      'banking.email.receipt-requested.v1',
      'banking.payment.captured.v1',
    ]);
  });
});
