import { uuidv7 } from '@ibanking/contracts';
import { type ReconciliationAuditRepositoryPort } from '../../ports/repositories/reconciliation-audit.repository.port';
import type { RedriveWorkCommand } from './redrive-work.command';

export class RedriveWorkHandler {
  constructor(private readonly auditRepo: ReconciliationAuditRepositoryPort) {}

  async execute(command: RedriveWorkCommand): Promise<{ redriveId: string }> {
    const redriveId = uuidv7();
    await this.auditRepo.recordRedrive({
      id: redriveId,
      workId: command.workId,
      serviceName: command.serviceName,
      actor: command.actor,
      reason: command.reason,
      previousAttempts: command.previousAttempts,
      recordedAt: new Date(),
    });

    console.info(
      `[RedriveWorkHandler] Recorded work redrive ${redriveId} for service ${command.serviceName}, workId ${command.workId}`,
    );

    return { redriveId };
  }
}
