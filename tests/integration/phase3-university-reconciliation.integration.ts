import { encodeSagaCommand } from '../../apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command';
import { PostgresReconciliationAuditRepository } from '../../apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-reconciliation-audit.repository';
import { RedrivePaymentOutcomeCommand } from '../../apps/reconciliation-service/src/reconciliation/application/commands/redrive-payment-outcome/redrive-payment-outcome.command';
import { RedrivePaymentOutcomeHandler } from '../../apps/reconciliation-service/src/reconciliation/application/commands/redrive-payment-outcome/redrive-payment-outcome.handler';
import { RecoverUniversityOutcomeCommand } from '../../apps/payment-service/src/payment/application/commands/recover-university-outcome/recover-university-outcome.command';
import { RecoverUniversityOutcomeHandler } from '../../apps/payment-service/src/payment/application/commands/recover-university-outcome/recover-university-outcome.handler';
import { ReconciliationPageRecord } from '../../apps/reconciliation-service/src/reconciliation/application/records/reconciliation-page.record';
import { completeFixturePayment } from '../support/university-evidence-fixture';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient as ReconciliationPrismaClient } from '@prisma/client-reconciliation';
import { runPoolTransaction, runSqlMigrations } from '@ibanking/runtime';
import { Payment, PaymentSaga } from '../../apps/payment-service/src/payment/domain';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresObligationGuardRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository';
import { PostgresUniversityInboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-university-inbox.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { ApplyUniversityOutcomeCommand } from '../../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.command';
import { ApplyUniversityOutcomeHandler } from '../../apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler';
import { SagaCommandDispatcher } from '../../apps/payment-service/src/payment/application/saga/saga-command.dispatcher';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import {
  acceptedUniversityEvidence,
  prepareUniversityHold,
} from '../support/university-evidence-fixture';
import { PostgresDiscrepancyRepository } from '../../apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-discrepancy.repository';
import { PostgresTerminalScan } from '../../apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-terminal-scan';
import { ReconcileTerminalsCommand } from '../../apps/reconciliation-service/src/reconciliation/application/commands/reconcile-terminals/reconcile-terminals.command';
import {
  ReconcileTerminalsHandler,
  universityTerminalStream,
} from '../../apps/reconciliation-service/src/reconciliation/application/commands/reconcile-terminals/reconcile-terminals.handler';
import { AuditAccountingLagCommand } from '../../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.command';
import { AuditAccountingLagHandler } from '../../apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.handler';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);

const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;
const RECONCILIATION_DB_URL = `postgresql://reconciliation_user:reconciliation_password@${PG_HOST}:${PG_PORT}/reconciliation_db`;

describe('Phase 3 Real PostgreSQL University ACL & Reconciliation Suite (WS-6 & WS-7)', () => {
  let paymentPool: Pool;
  let reconciliationPool: Pool;
  let reconciliationPrisma: ReconciliationPrismaClient;

  beforeAll(async () => {
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 10 });
    reconciliationPool = new Pool({ connectionString: RECONCILIATION_DB_URL, max: 10 });

    await Promise.all([
      runSqlMigrations(
        paymentPool,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(reconciliationPool, 'apps/reconciliation-service/migrations'),
    ]);

    reconciliationPrisma = new ReconciliationPrismaClient({
      datasources: { db: { url: RECONCILIATION_DB_URL } },
    });
    await reconciliationPrisma.$connect();
  });

  afterAll(async () => {
    await Promise.allSettled([
      reconciliationPrisma?.$disconnect(),
      paymentPool?.end(),
      reconciliationPool?.end(),
    ]);
  });

  it('WS-6 (F-10/D2): validates fingerprint BEFORE writing university_inbox so bad callbacks never poison inbox on retry', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const sagaRepo = new PostgresPaymentSagaRepository(paymentPool);
    const inboxRepo = new PostgresUniversityInboxRepository();
    const uow = new PostgresPaymentUnitOfWork(paymentPool);
    const outbox = new PostgresPaymentOutboxRepository();
    const handler = new ApplyUniversityOutcomeHandler(
      paymentRepo,
      sagaRepo,
      uow,
      inboxRepo,
      new SagaCommandDispatcher(outbox, encodeSagaCommand),
      outbox,
      'test-bank',
    );

    const paymentId = randomUUID();
    const payment = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId: randomUUID(),
      accountId: randomUUID(),
      studentId: 'SV-601',
      obligationId: randomUUID(),
      obligationVersion: 'v1',
      amountVnd: 2_000_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'cb@example.com',
    });
    prepareUniversityHold(payment, 'test-bank');
    const evidence = acceptedUniversityEvidence(payment, 'test-bank');

    const saga = PaymentSaga.create({
      now: new Date(),
      id: paymentId,
      payload: {},
      initialStep: 'AWAIT_UNIVERSITY',
      initialStatus: 'RUNNING',
    });

    await uow.transaction(async (client) => {
      await paymentRepo.save(payment, client);
      await sagaRepo.save(saga, client);
    });

    const eventId = randomUUID();
    const callback = { kind: 'CALLBACK', eventId } as const;
    const invalid = new ApplyUniversityOutcomeCommand(
      paymentId,
      { ...evidence, requestFingerprint: '0'.repeat(64) },
      callback,
    );
    expect(await handler.execute(invalid)).toBe('CONFLICT');
    expect(await handler.execute(invalid)).toBe('CONFLICT');
    const inboxCount = () =>
      paymentPool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM university_inbox WHERE event_id = $1',
        [eventId],
      );
    expect((await inboxCount()).rows[0].count).toBe('0');

    const valid = new ApplyUniversityOutcomeCommand(paymentId, evidence, callback);
    expect((await Promise.all([handler.execute(valid), handler.execute(valid)])).sort()).toEqual([
      'APPLIED',
      'REPLAY',
    ]);
    expect((await inboxCount()).rows[0].count).toBe('1');

    const effects = await paymentPool.query<{ event_type: string }>(
      'SELECT event_type FROM payment_outbox_events WHERE aggregate_id = $1 ORDER BY event_type',
      [paymentId],
    );
    expect(effects.rows.map((row) => row.event_type)).toEqual([
      'account.command.capture-funds.v1',
      'banking.payment.university-confirmed.v1',
    ]);
  });

  it('WS-6 (F-27/D4): obligationGuardRepository.claim blocks claiming an obligation already settled by a SUCCEEDED payment', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const guardRepo = new PostgresObligationGuardRepository(paymentPool);

    const obligationId = randomUUID();
    const payment1 = Payment.create({
      createdAt: new Date(),
      id: randomUUID(),
      payerId: randomUUID(),
      accountId: randomUUID(),
      studentId: 'SV-602',
      obligationId,
      obligationVersion: 'v1',
      amountVnd: 3_000_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'guard@example.com',
    });
    payment1.markProcessing();
    completeFixturePayment(payment1);

    await runPoolTransaction(paymentPool, (client) => paymentRepo.save(payment1, client));

    // Even with no row in obligation_guards, claiming for a second payment on the same obligation must fail!
    const claimed = await runPoolTransaction(paymentPool, (client) =>
      guardRepo.claim(obligationId, randomUUID(), client),
    );
    expect(claimed).toBe(false);
  });

  it('replays a Payment outcome redrive without borrowing an active lease or duplicating capture intent', async () => {
    const payments = new PostgresPaymentRepository(paymentPool);
    const sagas = new PostgresPaymentSagaRepository(paymentPool);
    const outbox = new PostgresPaymentOutboxRepository();
    const uow = new PostgresPaymentUnitOfWork(paymentPool);
    const paymentId = randomUUID();
    const aggregate = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId: randomUUID(),
      accountId: randomUUID(),
      obligationId: randomUUID(),
      obligationVersion: '1',
      amountVnd: 10_000n,
      termsVersion: '1',
      recipientEmail: 'redrive@example.test',
    });
    prepareUniversityHold(aggregate, 'test-bank');
    const evidence = acceptedUniversityEvidence(aggregate, 'test-bank');
    const {
      rows: [{ now }],
    } = await paymentPool.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    const saga = PaymentSaga.create({
      id: paymentId,
      payload: {},
      initialStep: 'AWAIT_UNIVERSITY',
      now,
    });
    await uow.transaction(async (client) => {
      await payments.save(aggregate, client);
      await sagas.save(saga, client);
    });
    const originalClaim = randomUUID();
    await expect(sagas.tryClaimById(paymentId, originalClaim, 30_000)).resolves.toMatchObject({
      claimToken: originalClaim,
    });
    const apply = new ApplyUniversityOutcomeHandler(
      payments,
      sagas,
      uow,
      new PostgresUniversityInboxRepository(),
      new SagaCommandDispatcher(outbox, encodeSagaCommand),
      outbox,
      'test-bank',
    );
    const gateway = { inquirePayment: vi.fn(async () => evidence) };
    const recover = new RecoverUniversityOutcomeHandler(gateway, apply);
    const redrive = new RedrivePaymentOutcomeHandler(
      new PostgresReconciliationAuditRepository(reconciliationPool),
      { recover: (id, source) => recover.execute(new RecoverUniversityOutcomeCommand(id, source)) },
      () => now,
    );
    const requestId = randomUUID();
    const command = new RedrivePaymentOutcomeCommand(
      requestId,
      paymentId,
      'operator',
      'Lost University callback',
    );
    await expect(redrive.execute(command)).resolves.toEqual({
      redriveId: requestId,
      outcome: 'BUSY',
    });
    expect((await sagas.findById(paymentId))?.claimToken).toBe(originalClaim);
    expect((await payments.findById(paymentId))?.outcomeEvidence).toBeNull();
    await paymentPool.query(
      "UPDATE payment_sagas SET lease_until=clock_timestamp()- interval '60 seconds' WHERE id=$1 AND claim_token=$2",
      [paymentId, originalClaim],
    );
    const result = await Promise.all([redrive.execute(command), redrive.execute(command)]);
    expect(result.map((row) => row.outcome).sort()).toEqual(['APPLIED', 'REPLAY']);
    await expect(
      redrive.execute(
        new RedrivePaymentOutcomeCommand(requestId, paymentId, 'operator', 'changed'),
      ),
    ).rejects.toThrow('belongs to different work');
    expect((await payments.findById(paymentId))?.outcomeEvidence).toEqual(evidence);
    const intents = await paymentPool.query(
      "SELECT id FROM payment_outbox_events WHERE aggregate_id=$1 AND event_type='account.command.capture-funds.v1'",
      [paymentId],
    );
    expect(intents.rowCount).toBe(1);
    const audit = await reconciliationPool.query('SELECT id FROM work_redrives WHERE work_id=$1', [
      paymentId,
    ]);
    expect(audit.rows).toEqual([{ id: requestId }]);
  });

  it('fences competing checkpoint writers and rolls back an incomplete audit page', async () => {
    const worker = new PostgresTerminalScan(reconciliationPool);
    const replacement = new PostgresTerminalScan(reconciliationPool);
    const stream = 'scan-fixture:' + randomUUID();
    const page = () =>
      ReconciliationPageRecord.create({
        id: randomUUID(),
        actor: 'fixture',
        recordedAt: new Date(),
        inputCursor: null,
        nextCursor: null,
        matched: 0,
        quarantined: 0,
      });
    const a = page();
    const b = page();
    const candidates = [a, b].map((record, i) => ({
      page: record,
      quarantines: [],
      discrepancies: [],
      checkpoint: { stream, expected: null, resume: 'checkpoint-' + i },
    }));
    const votes = await Promise.all([
      worker.commitPage(candidates[0]!),
      replacement.commitPage(candidates[1]!),
    ]);
    expect(votes.filter(Boolean)).toHaveLength(1);
    const current = candidates[votes.indexOf(true)]!.checkpoint.resume;
    expect(await replacement.getCursor(stream)).toBe(current);

    const interrupted = page();
    await expect(
      worker.commitPage({
        page: interrupted,
        checkpoint: { stream, expected: current, resume: 'uncommitted' },
        discrepancies: [],
        quarantines: [
          {
            id: 'invalid-uuid',
            paymentId: randomUUID(),
            source: 'UNIVERSITY_EXPORT',
            reason: 'fixture injected failure',
            payload: {},
            recordedAt: new Date(),
          },
        ],
      }),
    ).rejects.toMatchObject({ code: '22P02' });
    expect(await replacement.getCursor(stream)).toBe(current);
    const audit = await reconciliationPool.query(
      'SELECT id FROM reconciliation_pages WHERE id = ANY($1::uuid[])',
      [[a.id, b.id, interrupted.id]],
    );
    expect(audit.rows).toEqual([{ id: candidates[votes.indexOf(true)]!.page.id }]);
    await expect(
      replacement.commitPage({
        page: interrupted,
        quarantines: [],
        discrepancies: [],
        checkpoint: { stream, expected: current, resume: 'recovered' },
      }),
    ).resolves.toBe(true);
    expect(await worker.getCursor(stream)).toBe('recovered');
  });

  it('WS-7 (F-29/E2): persists monotonic reconciliation_cursors, deduplicates settlement_quarantine via digest, and flags empty-entry journals as AMOUNT_MISMATCH', async () => {
    const scan = new PostgresTerminalScan(reconciliationPool);
    const discrepancyRepo = new PostgresDiscrepancyRepository(reconciliationPool);

    const missingPaymentId = randomUUID();
    const mockUniversityExport = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          items: [
            {
              bankId: 'bank-ibanking',
              paymentId: missingPaymentId,
              outcome: 'ACCEPTED',
              settlementId: randomUUID(),
              recordedAt: new Date().toISOString(),
            },
          ],
          nextCursor: 'cursor-100',
          resumeCursor: 'cursor-100',
        })
        .mockResolvedValueOnce({
          items: [
            {
              bankId: 'bank-ibanking',
              paymentId: missingPaymentId,
              outcome: 'ACCEPTED',
              settlementId: randomUUID(),
              recordedAt: new Date().toISOString(),
            },
          ],
          nextCursor: null,
          resumeCursor: 'completed-100',
        }),
    };
    const mockPaymentClient = {
      getPayment: vi.fn().mockResolvedValue(null),
    };

    const reconcileHandler = new ReconcileTerminalsHandler(
      'bank-ibanking',
      mockUniversityExport as never,
      mockPaymentClient,
      { recover: vi.fn().mockResolvedValue('REPLAY') },
      { account: { getReservation: vi.fn() }, ledger: { getJournal: vi.fn() } },
      scan,
      randomUUID,
      (paymentId, reason) => paymentId + ':' + reason,
      () => new Date(),
    );

    // Cycle 1: advances cursor to cursor-100 and quarantines missingPaymentId
    const scheduled = new ReconcileTerminalsCommand('test-actor', null, true);
    const stream = universityTerminalStream('bank-ibanking');
    await reconcileHandler.execute(scheduled);
    expect(await scan.getCursor(stream)).toBe('cursor-100');

    // The final page persists its completed position. Its evidence is still deduped.
    await reconcileHandler.execute(scheduled);
    expect(await scan.getCursor(stream)).toBe('completed-100');
    expect(mockUniversityExport.read).toHaveBeenNthCalledWith(2, 'cursor-100');

    const quarantineCount = await reconciliationPrisma.settlementQuarantineRecord.count({
      where: { paymentId: missingPaymentId },
    });
    expect(quarantineCount).toBe(1);

    // AuditAccountingLagHandler flags a SUCCEEDED payment with empty journal entries as AMOUNT_MISMATCH
    const corruptPaymentId = randomUUID();
    const lagHandler = new AuditAccountingLagHandler(
      {
        getPayment: vi.fn().mockResolvedValue({
          payment_id: corruptPaymentId,
          status: 'SUCCEEDED',
          amount_vnd: '1000000',
          created_at_iso: new Date(Date.now() - 120_000).toISOString(),
          completed_at_iso: new Date(Date.now() - 100_000).toISOString(),
        }),
      } as never,
      {
        getJournal: vi.fn().mockResolvedValue({
          journal_id: randomUUID(),
          payment_id: corruptPaymentId,
          operation: 'CAPTURE',
          posted_at_iso: new Date().toISOString(),
          entries: [], // Empty/corrupt!
        }),
      } as never,
      discrepancyRepo,
    );

    const lagResult = await lagHandler.execute(
      new AuditAccountingLagCommand([corruptPaymentId], 60),
    );
    expect(lagResult.healthyCount).toBe(0);

    const openMismatch = await discrepancyRepo.findByPaymentIdAndType(
      corruptPaymentId,
      'AMOUNT_MISMATCH',
    );
    expect(openMismatch).not.toBeNull();
    expect(openMismatch?.resolved).toBe(false);
  });
});
