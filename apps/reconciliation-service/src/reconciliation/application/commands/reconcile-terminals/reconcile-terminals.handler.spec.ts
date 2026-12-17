import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { TerminalResult } from '@ibanking/contracts/settlement';
import type { GetPaymentResponse } from '@ibanking/contracts/grpc';
import type { ReconciliationConfig } from '@ibanking/runtime/config';
import { ReconcileTerminalsCommand } from './reconcile-terminals.command';
import { ReconcileTerminalsHandler } from './reconcile-terminals.handler';
import type { UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import type { PaymentClientPort } from '../../ports/clients/payment-client.port';
import type {
  QuarantineItem,
  ReconciliationAuditRepositoryPort,
} from '../../ports/repositories/reconciliation-audit.repository.port';
import type { DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import type { ReconciliationPageRecord } from '../../records/reconciliation-page.record';
import type { Discrepancy } from '../../../domain/entities/discrepancy.entity';

const mockConfig = {
  PARTNER_BANK_ID: 'VCB_DIGITAL',
} as unknown as ReconciliationConfig;

describe('ReconcileTerminalsHandler', () => {
  it('audits matching SUCCEEDED payments without executing manual recovery', async () => {
    const mockTerminalItems: TerminalResult[] = [
      {
        outcome: 'ACCEPTED',
        settlementId: '00000000-0000-0000-0000-000000000001',
        bankId: 'VCB_DIGITAL',
        paymentId: 'pay-001',
        requestFingerprint: 'a'.repeat(64),
        recordedAt: '2026-11-18T10:00:00.000Z',
      },
    ];

    const mockPayment: GetPaymentResponse = {
      payment_id: 'pay-001',
      payer_id: 'payer-001',
      account_id: 'acc-001',
      obligation_id: 'OBLIG01',
      student_id: 'STUDENT01',
      amount_vnd: '2000000',
      status: 'SUCCEEDED',
      failure_code: '',
      version: 1,
      created_at_iso: '2026-11-18T09:55:00.000Z',
      completed_at_iso: '2026-11-18T10:00:01.000Z',
      terms_version: '2026.1',
      recipient_email: 'user@example.com',
    };

    const university: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({
        items: mockTerminalItems,
        nextCursor: 'cursor-page-2',
        resumeCursor: 'scheduled-resume',
      }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockPayment),
    };
    const recordedPages: ReconciliationPageRecord[] = [];
    const auditRepo: ReconciliationAuditRepositoryPort = {
      record: vi.fn().mockImplementation((page: ReconciliationPageRecord) => {
        recordedPages.push(page);
        return Promise.resolve();
      }),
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

    const recover = vi.fn().mockResolvedValue('REPLAY');
    const handler = new ReconcileTerminalsHandler(
      mockConfig.PARTNER_BANK_ID,
      university,
      paymentClient,
      { recover },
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

    const summary = await handler.execute(
      new ReconcileTerminalsCommand('admin-operator', 'cursor-page-1'),
    );

    expect(summary.matched).toBe(1);
    expect(summary.quarantined).toBe(0);
    expect(summary.nextCursor).toBe('cursor-page-2');
    expect(recordedPages).toHaveLength(1);
    expect(recordedPages[0].inputCursor).toBe('cursor-page-1');
    expect(recordedPages[0].nextCursor).toBe('cursor-page-2');
    expect(recover).not.toHaveBeenCalled();

    await handler.execute(new ReconcileTerminalsCommand('scheduler', null, true));
    expect(recover).toHaveBeenCalledExactlyOnceWith('pay-001', {
      kind: 'EXPORT',
      evidence: mockTerminalItems[0],
    });
  });

  it('quarantines items with missing payment records and flags discrepancy', async () => {
    const mockTerminalItems: TerminalResult[] = [
      {
        outcome: 'ACCEPTED',
        settlementId: '00000000-0000-0000-0000-000000000002',
        bankId: 'VCB_DIGITAL',
        paymentId: 'pay-missing',
        requestFingerprint: 'a'.repeat(64),
        recordedAt: '2026-11-18T10:00:00.000Z',
      },
    ];

    const university: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({
        items: mockTerminalItems,
        nextCursor: null,
        resumeCursor: 'scheduled-resume',
      }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(null),
    };
    const quarantined: QuarantineItem[] = [];
    const auditRepo: ReconciliationAuditRepositoryPort = {
      record: vi.fn().mockResolvedValue(undefined),
      getLastPage: vi.fn().mockResolvedValue(null),
      recordQuarantine: vi.fn().mockImplementation((item: QuarantineItem) => {
        quarantined.push(item);
        return Promise.resolve();
      }),
      recordRedrive: vi.fn().mockResolvedValue(undefined),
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
      mockConfig.PARTNER_BANK_ID,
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

    const summary = await handler.execute(new ReconcileTerminalsCommand('admin-operator', null));

    expect(summary.matched).toBe(0);
    expect(summary.quarantined).toBe(1);
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0].reason).toBe('PAYMENT_RECORD_NOT_FOUND');
    expect(discrepancies).toHaveLength(1);
    expect(discrepancies[0].discrepancyType).toBe('UNRESOLVED_SETTLEMENT_MISMATCH');
  });

  it('quarantines items with bankId mismatch', async () => {
    const mockTerminalItems: TerminalResult[] = [
      {
        outcome: 'ACCEPTED',
        settlementId: '00000000-0000-0000-0000-000000000003',
        bankId: 'OTHER_BANK', // differs from VCB_DIGITAL
        paymentId: 'pay-other-bank',
        requestFingerprint: 'a'.repeat(64),
        recordedAt: '2026-11-18T10:00:00.000Z',
      },
    ];

    const university: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({
        items: mockTerminalItems,
        nextCursor: null,
        resumeCursor: 'scheduled-resume',
      }),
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
      mockConfig.PARTNER_BANK_ID,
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

    const summary = await handler.execute(new ReconcileTerminalsCommand('admin-operator', null));

    expect(summary.matched).toBe(0);
    expect(summary.quarantined).toBe(1);
    expect(discrepancies).toHaveLength(1);
    expect(discrepancies[0].discrepancyType).toBe('UNRESOLVED_SETTLEMENT_MISMATCH');
    expect(discrepancies[0].details.reason).toBe('BANK_ID_MISMATCH');
  });
});
