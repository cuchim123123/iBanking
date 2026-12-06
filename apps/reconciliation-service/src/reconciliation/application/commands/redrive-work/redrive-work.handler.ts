import { type ReconciliationAuditRepositoryPort } from '../../ports/repositories/reconciliation-audit.repository.port';
import type { RedriveWorkCommand } from './redrive-work.command';

export class RedriveWorkHandler {
  constructor(
    private readonly auditRepo: Pick<ReconciliationAuditRepositoryPort, 'recordRedrive'>,
    private readonly newRecordId: () => string,
  ) {}

  async execute(command: RedriveWorkCommand): Promise<{ redriveId: string; rescheduled: false }> {
    const redriveId = this.newRecordId();
    await this.auditRepo.recordRedrive({
      id: redriveId,
      workId: command.workId,
      serviceName: command.serviceName,
      actor: command.actor,
      reason: command.reason,
      previousAttempts: command.previousAttempts,
      recordedAt: new Date(),
    });

    return { redriveId, rescheduled: false };
  }
}
