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
  it('successfully reconciles matching SUCCEEDED payments and advances cursor', async () => {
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
      read: vi.fn().mockResolvedValue({ items: mockTerminalItems, nextCursor: 'cursor-page-2' }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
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
      mockConfig,
      university,
      paymentClient,
      auditRepo,
      discrepancyRepo,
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
      read: vi.fn().mockResolvedValue({ items: mockTerminalItems, nextCursor: null }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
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
      mockConfig,
      university,
      paymentClient,
      auditRepo,
      discrepancyRepo,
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
      read: vi.fn().mockResolvedValue({ items: mockTerminalItems, nextCursor: null }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(null),
    };
    const auditRepo: ReconciliationAuditRepositoryPort = {
      record: vi.fn().mockResolvedValue(undefined),
      getLastPage: vi.fn().mockResolvedValue(null),
      recordQuarantine: vi.fn().mockResolvedValue(undefined),
      recordRedrive: vi.fn().mockResolvedValue(undefined),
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
      mockConfig,
      university,
      paymentClient,
      auditRepo,
      discrepancyRepo,
    );

    const summary = await handler.execute(new ReconcileTerminalsCommand('admin-operator', null));

    expect(summary.matched).toBe(0);
    expect(summary.quarantined).toBe(1);
    expect(discrepancies).toHaveLength(1);
    expect(discrepancies[0].discrepancyType).toBe('UNRESOLVED_SETTLEMENT_MISMATCH');
    expect(discrepancies[0].details.reason).toBe('BANK_ID_MISMATCH');
  });
});
