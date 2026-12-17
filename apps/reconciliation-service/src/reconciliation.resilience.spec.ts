import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { TerminalResult } from '@ibanking/contracts/settlement';
import { ReleaseResult } from '@ibanking/contracts/grpc';
import type { GetPaymentResponse } from '@ibanking/contracts/grpc';
import { ReconcileTerminalsCommand } from './reconciliation/application/commands/reconcile-terminals/reconcile-terminals.command';
import { ReconcileTerminalsHandler } from './reconciliation/application/commands/reconcile-terminals/reconcile-terminals.handler';
import { AuditAccountingLagCommand } from './reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.command';
import { AuditAccountingLagHandler } from './reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import { AuditOrphanHoldsCommand } from './reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.command';
import { AuditOrphanHoldsHandler } from './reconciliation/application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import { ReconciliationRunner } from './reconciliation/infrastructure/scheduling/reconciliation.runner';
import type { UniversityTerminalExportPort } from './reconciliation/application/ports/clients/university-terminal-export.port';
import type { PaymentClientPort } from './reconciliation/application/ports/clients/payment-client.port';
import type { LedgerClientPort } from './reconciliation/application/ports/clients/ledger-client.port';
import type {
  QuarantineItem,
  ReconciliationAuditRepositoryPort,
} from './reconciliation/application/ports/repositories/reconciliation-audit.repository.port';
import type { DiscrepancyRepositoryPort } from './reconciliation/application/ports/repositories/discrepancy.repository.port';
import type { ReconciliationPageRecord } from './reconciliation/application/records/reconciliation-page.record';
import type { Discrepancy } from './reconciliation/domain/entities/discrepancy.entity';
import type { ReconciliationConfig } from '@ibanking/runtime/config';

const mockResilienceConfig = {
  PARTNER_BANK_ID: 'VCB_DIGITAL',
  RECONCILIATION_INTERVAL_MS: 100,
} as unknown as ReconciliationConfig;

describe('Reconciliation Service Resilience & Distributed Drift Audit', () => {
  it('detects mixed state: matched, quarantined, and tracks discrepancy records', async () => {
    const pageItems: TerminalResult[] = [
      {
        outcome: 'ACCEPTED',
        settlementId: '00000000-0000-0000-0000-000000000001',
        bankId: 'VCB_DIGITAL',
        paymentId: 'pay-matched',
        requestFingerprint: 'a'.repeat(64),
        recordedAt: new Date().toISOString(),
      },
      {
        outcome: 'ACCEPTED',
        settlementId: '00000000-0000-0000-0000-000000000002',
        bankId: 'VCB_DIGITAL',
        paymentId: 'pay-missing-in-bank',
        requestFingerprint: 'b'.repeat(64),
        recordedAt: new Date().toISOString(),
      },
      {
        outcome: 'ACCEPTED',
        settlementId: '00000000-0000-0000-0000-000000000003',
        bankId: 'OTHER_BANK', // Bank mismatch!
        paymentId: 'pay-bank-mismatch',
        requestFingerprint: 'c'.repeat(64),
        recordedAt: new Date().toISOString(),
      },
    ];

    const university: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({
        items: pageItems,
        nextCursor: 'cur-page-2',
        resumeCursor: 'scheduled-resume',
      }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
    };

    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockImplementation((id: string) => {
        if (id === 'pay-matched') {
          return Promise.resolve<GetPaymentResponse>({
            payment_id: 'pay-matched',
            payer_id: 'p-1',
            account_id: 'a-1',
            obligation_id: 'OB01',
            student_id: 'SV01',
            amount_vnd: '1500000',
            status: 'SUCCEEDED',
            failure_code: '',
            version: 1,
            created_at_iso: new Date().toISOString(),
            completed_at_iso: new Date().toISOString(),
            terms_version: '2026.1',
            recipient_email: 'u1@example.com',
          });
        }
        return Promise.resolve(null);
      }),
    };

    const quarantined: QuarantineItem[] = [];
    const recordedPages: ReconciliationPageRecord[] = [];
    const auditRepo: ReconciliationAuditRepositoryPort = {
      record: vi.fn().mockImplementation((page: ReconciliationPageRecord) => {
        recordedPages.push(page);
        return Promise.resolve();
      }),
      getLastPage: vi.fn().mockResolvedValue(null),
      recordQuarantine: vi.fn().mockImplementation((q: QuarantineItem) => {
        quarantined.push(q);
        return Promise.resolve();
      }),
      recordRedrive: vi.fn().mockImplementation(() => Promise.resolve()),
      admitPaymentRedrive: vi.fn().mockResolvedValue(true),
      getStatus: vi.fn().mockResolvedValue({ lastPage: null, quarantineCount: 0 }),
    };

    const discrepancies: Discrepancy[] = [];
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockImplementation((d: Discrepancy) => {
        discrepancies.push(d);
        return Promise.resolve();
      }),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new ReconcileTerminalsHandler(
      mockResilienceConfig.PARTNER_BANK_ID,
      university,
      paymentClient,
      { recover: vi.fn().mockResolvedValue('REPLAY') },
      {
        account: {
          getReservation: async (id) => {
            const payment = await paymentClient.getPayment(id);
            return (
              payment && {
                reservationId: id,
                accountId: payment.account_id,
                status: 'CAPTURED',
                amountVnd: String(payment.amount_vnd),
                createdAt: payment.created_at_iso,
              }
            );
          },
        },
        ledger: {
          getJournal: async (id) => {
            const payment = await paymentClient.getPayment(id);
            return (
              payment && {
                journal_id: 'fixture-journal',
                payment_id: id,
                operation: 'CAPTURE',
                posted_at_iso: payment.created_at_iso,
                entries: [
                  { account_id: payment.account_id, signed_amount_vnd: '-' + payment.amount_vnd },
                  { account_id: 'clearing', signed_amount_vnd: String(payment.amount_vnd) },
                ],
              }
            );
          },
        },
      },
      {
        getCursor: async () => null,
        commitPage: async ({ page, quarantines, discrepancies }) => {
          await auditRepo.record(page);
          for (const item of quarantines) await auditRepo.recordQuarantine(item);
          for (const item of discrepancies) await discrepancyRepo.save(item);
          return true;
        },
      },
      randomUUID,
      () => 'digest',
      () => new Date(),
    );

    const summary = await handler.execute(new ReconcileTerminalsCommand('worker', 'cur-page-1'));

    expect(summary.matched).toBe(1);
    expect(summary.quarantined).toBe(2);
    expect(summary.nextCursor).toBe('cur-page-2');
    expect(quarantined).toHaveLength(2);
    expect(discrepancies).toHaveLength(2);
    expect(discrepancies.map((d) => d.discrepancyType)).toContain('UNRESOLVED_SETTLEMENT_MISMATCH');
  });

  it('runs periodic runner cycle without unhandled exceptions', async () => {
    const university: UniversityTerminalExportPort = {
      read: vi
        .fn()
        .mockResolvedValue({ items: [], nextCursor: null, resumeCursor: 'scheduled-resume' }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(null),
    };
    const auditRepo: ReconciliationAuditRepositoryPort = {
      record: vi.fn().mockResolvedValue(undefined),
      getLastPage: vi.fn().mockResolvedValue(null),
      recordQuarantine: vi.fn().mockResolvedValue(undefined),
      recordRedrive: vi.fn().mockResolvedValue(undefined),
      admitPaymentRedrive: vi.fn().mockResolvedValue(true),
      getStatus: vi.fn().mockResolvedValue({ lastPage: null, quarantineCount: 0 }),
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new ReconcileTerminalsHandler(
      mockResilienceConfig.PARTNER_BANK_ID,
      university,
      paymentClient,
      { recover: vi.fn().mockResolvedValue('REPLAY') },
      {
        account: {
          getReservation: async (id) => {
            const payment = await paymentClient.getPayment(id);
            return (
              payment && {
                reservationId: id,
                accountId: payment.account_id,
                status: 'CAPTURED',
                amountVnd: String(payment.amount_vnd),
                createdAt: payment.created_at_iso,
              }
            );
          },
        },
        ledger: {
          getJournal: async (id) => {
            const payment = await paymentClient.getPayment(id);
            return (
              payment && {
                journal_id: 'fixture-journal',
                payment_id: id,
                operation: 'CAPTURE',
                posted_at_iso: payment.created_at_iso,
                entries: [
                  { account_id: payment.account_id, signed_amount_vnd: '-' + payment.amount_vnd },
                  { account_id: 'clearing', signed_amount_vnd: String(payment.amount_vnd) },
                ],
              }
            );
          },
        },
      },
      {
        getCursor: async () => null,
        commitPage: async ({ page, quarantines, discrepancies }) => {
          await auditRepo.record(page);
          for (const item of quarantines) await auditRepo.recordQuarantine(item);
          for (const item of discrepancies) await discrepancyRepo.save(item);
          return true;
        },
      },
      randomUUID,
      () => 'digest',
      () => new Date(),
    );

    const runner = new ReconciliationRunner(mockResilienceConfig, handler);

    await runner.runCycle();
    expect(university.read).toHaveBeenCalledWith(null);

    runner.start();
    runner.stop();
  });

  it('orchestrates five-way lag and orphan hold recovery under network failures', async () => {
    const paymentId = 'pay-lag-test';
    const mockPayment: GetPaymentResponse = {
      payment_id: paymentId,
      payer_id: 'p-1',
      account_id: 'a-1',
      obligation_id: 'ob-1',
      student_id: 'st-1',
      amount_vnd: '5000000',
      status: 'SUCCEEDED',
      failure_code: '',
      version: 1,
      created_at_iso: new Date(Date.now() - 120_000).toISOString(),
      completed_at_iso: new Date(Date.now() - 100_000).toISOString(),
      terms_version: '2026.1',
      recipient_email: 'p@test.com',
    };

    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockPayment),
    };

    // First call: ledger journal missing -> lag detected
    const ledgerClient: LedgerClientPort = {
      getJournal: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValue({
          journal_id: 'j-sync',
          payment_id: paymentId,
          operation: 'CAPTURE',
          posted_at_iso: new Date().toISOString(),
          entries: [
            { account_id: 'a-1', signed_amount_vnd: '-5000000' },
            { account_id: 'clearing', signed_amount_vnd: '5000000' },
          ],
        }),
    };

    const storedDiscrepancies: Map<string, Discrepancy> = new Map();
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockImplementation((d: Discrepancy) => {
        storedDiscrepancies.set(d.id, d);
        return Promise.resolve();
      }),
      findById: vi
        .fn()
        .mockImplementation((id: string) => Promise.resolve(storedDiscrepancies.get(id) ?? null)),
      findByPaymentIdAndType: vi.fn().mockImplementation((_pid: string, _type: string) => {
        const found = Array.from(storedDiscrepancies.values()).find(
          (d) => d.paymentId === _pid && d.discrepancyType === _type,
        );
        return Promise.resolve(found ?? null);
      }),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const lagHandler = new AuditAccountingLagHandler(paymentClient, ledgerClient, discrepancyRepo);

    // Run 1: Detects lag
    const run1 = await lagHandler.execute(new AuditAccountingLagCommand([paymentId], 60));
    expect(run1.laggingCount).toBe(1);
    expect(storedDiscrepancies.size).toBe(1);
    const disc = Array.from(storedDiscrepancies.values())[0];
    expect(disc.resolved).toBe(false);

    // Run 2: Ledger has caught up -> resolves lag discrepancy
    const run2 = await lagHandler.execute(new AuditAccountingLagCommand([paymentId], 60));
    expect(run2.healthyCount).toBe(1);
    expect(disc.resolved).toBe(true);

    // Now orphan hold audit
    const orphanPaymentId = 'pay-orphan-1';
    const mockReservation = {
      status: 'ACTIVE' as const,
      amountVnd: '2000000',
      createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    };

    const accountClient = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
    };

    const mockOrphanPayment: GetPaymentResponse = {
      payment_id: orphanPaymentId,
      payer_id: 'p-1',
      account_id: 'a-1',
      obligation_id: 'ob-1',
      student_id: 'st-1',
      amount_vnd: '2000000',
      status: 'EXPIRED',
      failure_code: 'TIMEOUT',
      version: 1,
      created_at_iso: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      completed_at_iso: new Date(Date.now() - 29 * 60 * 1000).toISOString(),
      terms_version: '2026.1',
      recipient_email: 'p@test.com',
    };

    const orphanPaymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockOrphanPayment),
    };

    const mockUniversityClient: UniversityTerminalExportPort = {
      read: vi
        .fn()
        .mockResolvedValue({ items: [], nextCursor: null, resumeCursor: 'scheduled-resume' }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' }),
    };

    const orphanHandler = new AuditOrphanHoldsHandler(
      accountClient,
      orphanPaymentClient,
      mockUniversityClient,
      discrepancyRepo,
    );

    const orphanResult = await orphanHandler.execute(
      new AuditOrphanHoldsCommand([orphanPaymentId], 20),
    );

    expect(orphanResult.orphanCount).toBe(1);
    expect(orphanResult.releasedCount).toBe(0);
    expect(accountClient.releaseReservation).not.toHaveBeenCalled();
  });
});
