import { describe, expect, it, vi } from 'vitest';
import type { GetPaymentResponse, GetJournalResponse } from '@ibanking/contracts/grpc';
import { AuditAccountingLagCommand } from './audit-accounting-lag.command';
import { AuditAccountingLagHandler } from './audit-accounting-lag.handler';
import type { PaymentClientPort } from '../../ports/clients/payment-client.port';
import type { LedgerClientPort } from '../../ports/clients/ledger-client.port';
import type { DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import { Discrepancy } from '../../../domain/entities/discrepancy.entity';

describe('AuditAccountingLagHandler', () => {
  it('marks payment healthy when Ledger journal exists and resolves existing discrepancy', async () => {
    const paymentId = 'pay-healthy';
    const mockPayment: GetPaymentResponse = {
      payment_id: paymentId,
      payer_id: 'payer-01',
      account_id: 'acc-01',
      obligation_id: 'ob-01',
      student_id: 'st-01',
      amount_vnd: '1000000',
      status: 'SUCCEEDED',
      failure_code: '',
      version: 1,
      created_at_iso: new Date(Date.now() - 100_000).toISOString(),
      completed_at_iso: new Date(Date.now() - 90_000).toISOString(),
      terms_version: '2026.1',
      recipient_email: 'user@example.com',
    };

    const mockJournal: GetJournalResponse = {
      journal_id: 'j-01',
      payment_id: paymentId,
      operation: 'CAPTURE',
      posted_at_iso: new Date(Date.now() - 85_000).toISOString(),
      entries: [
        { account_id: 'acc-01', signed_amount_vnd: '-1000000' },
        { account_id: 'clearing', signed_amount_vnd: '1000000' },
      ],
    };

    const existingDiscrepancy = Discrepancy.create({
      paymentId,
      discrepancyType: 'ACCOUNTING_LAG_ALERT',
      details: { initialLag: 70 },
    });

    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockPayment),
    };
    const ledgerClient: LedgerClientPort = {
      getJournal: vi.fn().mockResolvedValue(mockJournal),
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(existingDiscrepancy),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditAccountingLagHandler(paymentClient, ledgerClient, discrepancyRepo);

    const result = await handler.execute(new AuditAccountingLagCommand([paymentId], 60));

    expect(result.auditedCount).toBe(1);
    expect(result.healthyCount).toBe(1);
    expect(result.laggingCount).toBe(0);
    expect(existingDiscrepancy.resolved).toBe(true);
    expect(discrepancyRepo.save).toHaveBeenCalledWith(existingDiscrepancy);
  });

  it('tolerates temporary lag within threshold (< 60s)', async () => {
    const paymentId = 'pay-temp-lag';
    const mockPayment: GetPaymentResponse = {
      payment_id: paymentId,
      payer_id: 'payer-01',
      account_id: 'acc-01',
      obligation_id: 'ob-01',
      student_id: 'st-01',
      amount_vnd: '1000000',
      status: 'SUCCEEDED',
      failure_code: '',
      version: 1,
      created_at_iso: new Date(Date.now() - 30_000).toISOString(),
      completed_at_iso: new Date(Date.now() - 25_000).toISOString(), // 25s elapsed (< 60s)
      terms_version: '2026.1',
      recipient_email: 'user@example.com',
    };

    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockPayment),
    };
    const ledgerClient: LedgerClientPort = {
      getJournal: vi.fn().mockResolvedValue(null), // not yet posted
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditAccountingLagHandler(paymentClient, ledgerClient, discrepancyRepo);

    const result = await handler.execute(new AuditAccountingLagCommand([paymentId], 60));

    expect(result.auditedCount).toBe(1);
    expect(result.healthyCount).toBe(1);
    expect(result.laggingCount).toBe(0);
    expect(discrepancyRepo.save).not.toHaveBeenCalled();
  });

  it('flags ACCOUNTING_LAG_ALERT when lag exceeds threshold (>= 60s)', async () => {
    const paymentId = 'pay-stalled';
    const mockPayment: GetPaymentResponse = {
      payment_id: paymentId,
      payer_id: 'payer-01',
      account_id: 'acc-01',
      obligation_id: 'ob-01',
      student_id: 'st-01',
      amount_vnd: '1000000',
      status: 'SUCCEEDED',
      failure_code: '',
      version: 1,
      created_at_iso: new Date(Date.now() - 90_000).toISOString(),
      completed_at_iso: new Date(Date.now() - 75_000).toISOString(), // 75s elapsed (>= 60s)
      terms_version: '2026.1',
      recipient_email: 'user@example.com',
    };

    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockPayment),
    };
    const ledgerClient: LedgerClientPort = {
      getJournal: vi.fn().mockResolvedValue(null),
    };
    const savedDiscrepancies: Discrepancy[] = [];
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockImplementation((d: Discrepancy) => {
        savedDiscrepancies.push(d);
        return Promise.resolve();
      }),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditAccountingLagHandler(paymentClient, ledgerClient, discrepancyRepo);

    const result = await handler.execute(new AuditAccountingLagCommand([paymentId], 60));

    expect(result.auditedCount).toBe(1);
    expect(result.laggingCount).toBe(1);
    expect(savedDiscrepancies).toHaveLength(1);
    expect(savedDiscrepancies[0].discrepancyType).toBe('ACCOUNTING_LAG_ALERT');
  });
});
