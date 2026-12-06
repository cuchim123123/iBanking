import { describe, expect, it, vi } from 'vitest';
import { AuditOrphanHoldsCommand } from './audit-orphan-holds.command';
import { AuditOrphanHoldsHandler } from './audit-orphan-holds.handler';
import type { AccountClientPort } from '../../ports/clients/account-client.port';
import type { PaymentClientPort } from '../../ports/clients/payment-client.port';
import type { UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import type { DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';

type Observation = Awaited<ReturnType<UniversityTerminalExportPort['inquire']>>;

function setup(observation: Observation, ageMinutes = 25, paymentStatus = 'FAILED') {
  const account = {
    getReservation: vi.fn<AccountClientPort['getReservation']>().mockResolvedValue({
      status: 'ACTIVE',
      amountVnd: '3000000',
      createdAt: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
    }),
    // Represents a legacy client accidentally exposing a write RPC.
    releaseReservation: vi.fn(),
  };
  const payment: PaymentClientPort = {
    getPayment: vi.fn().mockResolvedValue({ status: paymentStatus }),
  };
  const university = {
    inquire: vi.fn().mockResolvedValue(observation),
    close: vi.fn(),
  };
  const discrepancies = {
    save: vi.fn<DiscrepancyRepositoryPort['save']>().mockResolvedValue(undefined),
    findById: vi.fn(),
    findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
    listUnresolved: vi.fn(),
    countUnresolved: vi.fn(),
  };
  const handler = new AuditOrphanHoldsHandler(account, payment, university, discrepancies);
  return { handler, account, university, discrepancies };
}

describe('AuditOrphanHoldsHandler', () => {
  it.each([
    ['REJECTED', { outcome: 'REJECTED' }, 'TERMINAL_OUTCOME_REQUIRES_PAYMENT_VERIFICATION'],
    ['CLOSED', { outcome: 'CLOSED' }, 'TERMINAL_OUTCOME_REQUIRES_PAYMENT_VERIFICATION'],
    ['404', null, 'UNIVERSITY_OUTCOME_MISSING'],
  ] as const)(
    'retains funds when %s is only an observation',
    async (_name, observation, reason) => {
      const { handler, account, university, discrepancies } = setup(observation);
      const report = await handler.execute(new AuditOrphanHoldsCommand(['pay-stale', 'PAY-STALE']));

      expect(report).toEqual({ auditedCount: 1, orphanCount: 1, releasedCount: 0 });
      expect(discrepancies.save).toHaveBeenCalledTimes(1);
      const [alert] = discrepancies.save.mock.calls[0];
      expect(alert.resolved).toBe(false);
      expect(alert.details.reason).toBe(reason);
      expect(account.releaseReservation).not.toHaveBeenCalled();
      expect(university.close).not.toHaveBeenCalled();
    },
  );

  it('reports observed acceptance with a stale hold for investigation', async () => {
    const { handler, account, discrepancies } = setup({ outcome: 'ACCEPTED' });
    const report = await handler.execute(new AuditOrphanHoldsCommand(['pay-accepted']));

    expect(report).toEqual({ auditedCount: 1, orphanCount: 0, releasedCount: 0 });
    expect(discrepancies.save.mock.calls[0][0].discrepancyType).toBe(
      'UNRESOLVED_SETTLEMENT_MISMATCH',
    );
    expect(account.releaseReservation).not.toHaveBeenCalled();
  });

  it('skips recent holds without reaching the University', async () => {
    const { handler, university, discrepancies } = setup(null, 3);
    expect(await handler.execute(new AuditOrphanHoldsCommand(['pay-recent']))).toEqual({
      auditedCount: 1,
      orphanCount: 0,
      releasedCount: 0,
    });
    expect(university.inquire).not.toHaveBeenCalled();
    expect(discrepancies.save).not.toHaveBeenCalled();
  });

  it.each(['QUEUED', 'UNAVAILABLE'] as const)('keeps %s evidence pending', async (kind) => {
    const { handler, account, university, discrepancies } = setup({ outcome: 'QUEUED' });
    if (kind === 'UNAVAILABLE') university.inquire.mockRejectedValue(new Error('Timeout'));
    expect(
      (await handler.execute(new AuditOrphanHoldsCommand(['pay-pending']))).releasedCount,
    ).toBe(0);
    expect(discrepancies.save).not.toHaveBeenCalled();
    expect(account.releaseReservation).not.toHaveBeenCalled();
  });
});
