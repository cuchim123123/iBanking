import { type ReconciliationAuditRepositoryPort } from '../ports/repositories/reconciliation-audit.repository.port';
import { type DiscrepancyRepositoryPort } from '../ports/repositories/discrepancy.repository.port';
import type { GetReconciliationStatusQuery } from './get-reconciliation-status.query';

export interface ReconciliationStatusDto {
  lastPage: {
    id: string;
    actor: string;
    inputCursor: string | null;
    nextCursor: string | null;
    matched: number;
    quarantined: number;
    recordedAt: string;
  } | null;
  quarantineCount: number;
  unresolvedDiscrepanciesCount: number;
}

export class GetReconciliationStatusHandler {
  constructor(
    private readonly auditRepo: ReconciliationAuditRepositoryPort,
    private readonly discrepancyRepo: DiscrepancyRepositoryPort,
  ) {}

  async execute(_query?: GetReconciliationStatusQuery): Promise<ReconciliationStatusDto> {
    void _query;
    const status = await this.auditRepo.getStatus();
    const unresolvedCount = await this.discrepancyRepo.countUnresolved();

    return {
      lastPage: status.lastPage
        ? {
            id: status.lastPage.id,
            actor: status.lastPage.actor,
            inputCursor: status.lastPage.inputCursor,
            nextCursor: status.lastPage.nextCursor,
            matched: status.lastPage.matched,
            quarantined: status.lastPage.quarantined,
            recordedAt: status.lastPage.recordedAt.toISOString(),
          }
        : null,
      quarantineCount: status.quarantineCount,
      unresolvedDiscrepanciesCount: unresolvedCount,
    };
  }
}
