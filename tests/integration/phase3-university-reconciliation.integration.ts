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
import { PostgresReconciliationAuditRepository } from '../../apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-reconciliation-audit.repository';
import { ReconcileTerminalsCommand } from '../../apps/reconciliation-service/src/reconciliation/application/commands/reconcile-terminals/reconcile-terminals.command';
import {
  ReconcileTerminalsHandler,
  UNIVERSITY_TERMINAL_STREAM,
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
    const inboxRepo = new PostgresUniversityInboxRepository(paymentPool);
    const uow = new PostgresPaymentUnitOfWork(paymentPool);
    const outbox = new PostgresPaymentOutboxRepository();
    const handler = new ApplyUniversityOutcomeHandler(
      paymentRepo,
      sagaRepo,
      uow,
      inboxRepo,
      new SagaCommandDispatcher(outbox),
      outbox,
      'test-bank',
    );

    const paymentId = randomUUID();
    const payment = Payment.create({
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
    payment1.placeHold(new Date(Date.now() + 60_000), {}, 'a'.repeat(64));
    payment1.markSucceeded({ outcome: 'ACCEPTED' });

    await runPoolTransaction(paymentPool, (client) => paymentRepo.save(payment1, client));

    // Even with no row in obligation_guards, claiming for a second payment on the same obligation must fail!
    const claimed = await runPoolTransaction(paymentPool, (client) =>
      guardRepo.claim(obligationId, randomUUID(), client),
    );
    expect(claimed).toBe(false);
  });

  it('WS-7 (F-29/E2): persists monotonic reconciliation_cursors, deduplicates settlement_quarantine via digest, and flags empty-entry journals as AMOUNT_MISMATCH', async () => {
    const auditRepo = new PostgresReconciliationAuditRepository(reconciliationPool);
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
        }),
    };
    const mockPaymentClient = {
      getPayment: vi.fn().mockResolvedValue(null),
    };

    const reconcileHandler = new ReconcileTerminalsHandler(
      { PARTNER_BANK_ID: 'bank-ibanking' } as never,
      mockUniversityExport as never,
      mockPaymentClient as never,
      auditRepo,
      discrepancyRepo,
    );

    // Cycle 1: advances cursor to cursor-100 and quarantines missingPaymentId
    await reconcileHandler.execute(new ReconcileTerminalsCommand('test-actor', null));
    expect(await auditRepo.getCursor(UNIVERSITY_TERMINAL_STREAM)).toBe('cursor-100');

    // Cycle 2: returns nextCursor=null -> cursor stays at cursor-100 and quarantine row is NOT duplicated!
    await reconcileHandler.execute(new ReconcileTerminalsCommand('test-actor', 'cursor-100'));
    expect(await auditRepo.getCursor(UNIVERSITY_TERMINAL_STREAM)).toBe('cursor-100');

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
