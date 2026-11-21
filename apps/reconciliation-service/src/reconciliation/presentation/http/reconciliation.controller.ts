import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard, apiError, ZodValidationPipe } from '@ibanking/runtime';
import { ReconcileTerminalsCommand } from '../../application/commands/reconcile-terminals/reconcile-terminals.command';
import { ReconcileTerminalsHandler } from '../../application/commands/reconcile-terminals/reconcile-terminals.handler';
import { AuditAccountingLagCommand } from '../../application/commands/audit-accounting-lag/audit-accounting-lag.command';
import { AuditAccountingLagHandler } from '../../application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import { AuditOrphanHoldsCommand } from '../../application/commands/audit-orphan-holds/audit-orphan-holds.command';
import { AuditOrphanHoldsHandler } from '../../application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import { RedriveWorkCommand } from '../../application/commands/redrive-work/redrive-work.command';
import { RedriveWorkHandler } from '../../application/commands/redrive-work/redrive-work.handler';
import { ResolveDiscrepancyCommand } from '../../application/commands/resolve-discrepancy/resolve-discrepancy.command';
import {
  DiscrepancyNotFoundError,
  ResolveDiscrepancyHandler,
} from '../../application/commands/resolve-discrepancy/resolve-discrepancy.handler';
import { GetReconciliationStatusQuery } from '../../application/queries/get-reconciliation-status.query';
import { GetReconciliationStatusHandler } from '../../application/queries/get-reconciliation-status.handler';
import { ListDiscrepanciesQuery } from '../../application/queries/list-discrepancies.query';
import { ListDiscrepanciesHandler } from '../../application/queries/list-discrepancies.handler';
import {
  auditAccountingLagBodySchema,
  auditOrphanHoldsBodySchema,
  reconcileTerminalsBodySchema,
  redriveWorkBodySchema,
  type ReconcileTerminalsBodyDto,
} from './dto/reconciliation.dto';

@Controller('api/v1/reconciliation')
@UseGuards(AdminAuthGuard)
export class ReconciliationController {
  constructor(
    private readonly reconcileTerminalsHandler: ReconcileTerminalsHandler,
    private readonly auditAccountingLagHandler: AuditAccountingLagHandler,
    private readonly auditOrphanHoldsHandler: AuditOrphanHoldsHandler,
    private readonly redriveWorkHandler: RedriveWorkHandler,
    private readonly resolveDiscrepancyHandler: ResolveDiscrepancyHandler,
    private readonly getStatusHandler: GetReconciliationStatusHandler,
    private readonly listDiscrepanciesHandler: ListDiscrepanciesHandler,
  ) {}

  @Get('status')
  async getStatus() {
    return this.getStatusHandler.execute(new GetReconciliationStatusQuery());
  }

  @Post('terminals')
  @HttpCode(HttpStatus.OK)
  async reconcileTerminals(
    @Body(new ZodValidationPipe(reconcileTerminalsBodySchema))
    body: Partial<ReconcileTerminalsBodyDto>,
  ) {
    return this.reconcileTerminalsHandler.execute(
      new ReconcileTerminalsCommand(body.actor ?? 'admin', body.cursor ?? null),
    );
  }

  @Get('discrepancies')
  async listDiscrepancies(@Query('limit') limitStr?: string) {
    const limit = limitStr !== undefined ? Number.parseInt(limitStr, 10) : 50;
    if (Number.isNaN(limit) || limit < 1 || limit > 200) {
      throw apiError(400, 'INVALID_REQUEST', 'limit must be an integer between 1 and 200.');
    }
    return this.listDiscrepanciesHandler.execute(new ListDiscrepanciesQuery(limit));
  }

  @Post('discrepancies/:id/resolve')
  @HttpCode(HttpStatus.OK)
  async resolveDiscrepancy(@Param('id') id: string) {
    if (!id || id.trim().length === 0) {
      throw apiError(400, 'INVALID_REQUEST', 'Discrepancy id is required.');
    }
    try {
      return await this.resolveDiscrepancyHandler.execute(new ResolveDiscrepancyCommand(id.trim()));
    } catch (error) {
      if (error instanceof DiscrepancyNotFoundError) {
        throw apiError(404, 'NOT_FOUND', error.message);
      }
      throw error;
    }
  }

  @Post('audit/accounting-lag')
  @HttpCode(HttpStatus.OK)
  async auditAccountingLag(
    @Body(new ZodValidationPipe(auditAccountingLagBodySchema))
    body: {
      paymentIds: string[];
      thresholdSeconds?: number;
    },
  ) {
    return this.auditAccountingLagHandler.execute(
      new AuditAccountingLagCommand(body.paymentIds, body.thresholdSeconds ?? 60),
    );
  }

  @Post('audit/orphan-holds')
  @HttpCode(HttpStatus.OK)
  async auditOrphanHolds(
    @Body(new ZodValidationPipe(auditOrphanHoldsBodySchema))
    body: {
      paymentIds: string[];
      thresholdMinutes?: number;
      autoRelease?: boolean;
    },
  ) {
    return this.auditOrphanHoldsHandler.execute(
      new AuditOrphanHoldsCommand(
        body.paymentIds,
        body.thresholdMinutes ?? 20,
        body.autoRelease ?? false,
      ),
    );
  }

  @Post('redrive')
  @HttpCode(HttpStatus.OK)
  async redriveWork(
    @Body(new ZodValidationPipe(redriveWorkBodySchema))
    body: {
      workId: string;
      serviceName: string;
      actor: string;
      reason: string;
      previousAttempts?: number;
    },
  ) {
    return this.redriveWorkHandler.execute(
      new RedriveWorkCommand(
        body.workId,
        body.serviceName,
        body.actor,
        body.reason,
        body.previousAttempts ?? 0,
      ),
    );
  }
}
