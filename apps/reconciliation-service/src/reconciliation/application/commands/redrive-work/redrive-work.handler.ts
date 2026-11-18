import { Inject, Injectable, Logger } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import {
  RECONCILIATION_AUDIT_PORT,
  type ReconciliationAuditRepositoryPort,
} from '../../ports/repositories/reconciliation-audit.repository.port';
import type { RedriveWorkCommand } from './redrive-work.command';

@Injectable()
export class RedriveWorkHandler {
  private readonly logger = new Logger(RedriveWorkHandler.name);

  constructor(
    @Inject(RECONCILIATION_AUDIT_PORT)
    private readonly auditRepo: ReconciliationAuditRepositoryPort,
  ) {}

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

    this.logger.log(
      `Recorded work redrive ${redriveId} for service ${command.serviceName}, workId ${command.workId}`,
    );

    return { redriveId };
  }
}
