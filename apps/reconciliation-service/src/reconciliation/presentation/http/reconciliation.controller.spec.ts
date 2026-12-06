import { auditOrphanHoldsBodySchema } from './dto/reconciliation.dto';
import { describe, expect, it, vi } from 'vitest';
import { ReconciliationController } from './reconciliation.controller';
import type { ReconcileTerminalsHandler } from '../../application/commands/reconcile-terminals/reconcile-terminals.handler';
import type { AuditAccountingLagHandler } from '../../application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import type { AuditOrphanHoldsHandler } from '../../application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import type { RedriveWorkHandler } from '../../application/commands/redrive-work/redrive-work.handler';
import type { ResolveDiscrepancyHandler } from '../../application/commands/resolve-discrepancy/resolve-discrepancy.handler';
import type { GetReconciliationStatusHandler } from '../../application/queries/get-reconciliation-status.handler';
import type { ListDiscrepanciesHandler } from '../../application/queries/list-discrepancies.handler';

describe('ReconciliationController', () => {
  it('delegates to respective handlers properly', async () => {
    const mockReconcile = {
      execute: vi.fn().mockResolvedValue({ matched: 1, quarantined: 0, nextCursor: 'next-1' }),
    } as unknown as ReconcileTerminalsHandler;

    const mockLag = {
      execute: vi.fn().mockResolvedValue({ auditedCount: 1, laggingCount: 0, healthyCount: 1 }),
    } as unknown as AuditAccountingLagHandler;

    const mockOrphan = {
      execute: vi.fn().mockResolvedValue({ auditedCount: 1, orphanCount: 0, releasedCount: 0 }),
    } as unknown as AuditOrphanHoldsHandler;

    const mockRedrive = {
      execute: vi.fn().mockResolvedValue({ redriveId: 'redrive-123', rescheduled: false }),
    } as unknown as RedriveWorkHandler;

    const mockResolve = {
      execute: vi.fn().mockResolvedValue({ resolved: true }),
    } as unknown as ResolveDiscrepancyHandler;

    const mockStatus = {
      execute: vi.fn().mockResolvedValue({
        lastPage: null,
        quarantineCount: 0,
        unresolvedDiscrepanciesCount: 0,
      }),
    } as unknown as GetReconciliationStatusHandler;

    const mockList = {
      execute: vi.fn().mockResolvedValue([]),
    } as unknown as ListDiscrepanciesHandler;

    const controller = new ReconciliationController(
      mockReconcile,
      mockLag,
      mockOrphan,
      mockRedrive,
      mockResolve,
      mockStatus,
      mockList,
    );

    const status = await controller.getStatus();
    expect(status.quarantineCount).toBe(0);

    const reconcileRes = await controller.reconcileTerminals({ actor: 'admin', cursor: 'cur-1' });
    expect(reconcileRes.matched).toBe(1);

    const redriveRes = await controller.redriveWork({
      workId: 'w-1',
      serviceName: 'payment-service',
      actor: 'operator',
      reason: 'test',
    });
    expect(redriveRes).toEqual({ redriveId: 'redrive-123', rescheduled: false });

    const resolveRes = await controller.resolveDiscrepancy('disc-1');
    expect(resolveRes.resolved).toBe(true);

    const lagRes = await controller.auditAccountingLag({ paymentIds: ['p-1'] });
    expect(lagRes.healthyCount).toBe(1);

    const orphanRes = await controller.auditOrphanHolds({
      paymentIds: ['p-1'],
      thresholdMinutes: 20,
    });
    expect(orphanRes.auditedCount).toBe(1);

    const listRes = await controller.listDiscrepancies({ limit: 10 });
    expect(listRes).toEqual([]);
  });
});
describe('reconciliation hold audit input', () => {
  it('rejects the retired auto-release flag and accepts audit-only requests', () => {
    expect(auditOrphanHoldsBodySchema.safeParse({ autoRelease: true }).success).toBe(false);
    expect(auditOrphanHoldsBodySchema.safeParse({ autoRelease: false }).success).toBe(true);
    expect(auditOrphanHoldsBodySchema.safeParse({}).success).toBe(true);
  });
});
