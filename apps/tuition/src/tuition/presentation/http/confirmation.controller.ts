import { Body, Controller, Get, Inject, Param, Put, Query, Res, UseGuards } from '@nestjs/common';
import { submissionSchema, type Submission } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  CloseConfirmationCommand,
  CloseConfirmationHandler,
  SubmitConfirmationCommand,
  SubmitConfirmationHandler,
} from '../../application/commands';
import type { Admission } from '../../application/commands/submit-confirmation/confirmation-admission';
import { ConfirmationStatusHandler } from '../../application/queries/confirmation-status.handler';
import { TerminalExportHandler } from '../../application/queries/terminal-export.handler';
import {
  decodeExportCursor,
  encodeExportCursor,
  exportLimitQuerySchema,
  exportModeQuerySchema,
  paymentIdParamSchema,
} from './dto/confirmation.dto';
import { PartnerAuthGuard } from './partner-auth.guard';

interface ResponseControl {
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
}

const admissionErrors = {
  TOO_EARLY: [409, 'Acceptance window has not elapsed'] as const,
  IDEMPOTENCY_CONFLICT: [409, 'Payment ID belongs to another settlement envelope'] as const,
  INVALID_WINDOW: [422, 'Acceptance window exceeds University limit'] as const,
};

function unwrapAdmission(result: Admission) {
  if ('error' in result) {
    const [status, message] = admissionErrors[result.error];
    throw apiError(status, result.error, message);
  }
  return result;
}

@Controller('v1/banks/:bankId/tuition-confirmations')
@UseGuards(PartnerAuthGuard)
export class ConfirmationController {
  constructor(
    private readonly submitConfirmation: SubmitConfirmationHandler,
    private readonly closeConfirmation: CloseConfirmationHandler,
    private readonly query: ConfirmationStatusHandler,
    private readonly terminalExport: TerminalExportHandler,
    @Inject(SERVICE_CONFIG) private readonly config: TuitionConfig,
  ) {}

  @Put(':paymentId')
  async submit(
    @Param('bankId') bankId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment ID'))
    paymentId: string,
    @Body(new ZodValidationPipe(submissionSchema, 'Invalid settlement envelope')) body: Submission,
    @Res({ passthrough: true }) response: ResponseControl,
  ) {
    const result = unwrapAdmission(
      await this.submitConfirmation.execute(new SubmitConfirmationCommand(bankId, paymentId, body)),
    );
    if (result.outcome === 'QUEUED') {
      response.status(202);
      response.setHeader(
        'Location',
        `/v1/banks/${encodeURIComponent(bankId)}/tuition-confirmations/${paymentId}`,
      );
      response.setHeader('Retry-After', String(Math.ceil(this.config.WORK_INQUIRY_MS / 1000)));
    }
    return result;
  }

  @Put(':paymentId/closure')
  async close(
    @Param('bankId') bankId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment ID'))
    paymentId: string,
    @Body(new ZodValidationPipe(submissionSchema, 'Invalid settlement envelope')) body: Submission,
  ) {
    return unwrapAdmission(
      await this.closeConfirmation.execute(new CloseConfirmationCommand(bankId, paymentId, body)),
    );
  }

  @Get(':paymentId')
  async inquire(
    @Param('bankId') bankId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment ID'))
    paymentId: string,
  ) {
    const result = await this.query.execute(bankId, paymentId);
    if (!result) throw apiError(404, 'OPERATION_NOT_FOUND', 'No University operation is visible');
    return result;
  }

  @Get()
  async exportResults(
    @Param('bankId') bankId: string,
    @Query('cursor') cursor: unknown,
    @Query('limit', new ZodValidationPipe(exportLimitQuerySchema, 'Invalid export page size'))
    limit: number,
    @Query('mode', new ZodValidationPipe(exportModeQuerySchema, 'Invalid export mode'))
    mode?: 'incremental',
  ) {
    const position = cursor === undefined ? null : decodeExportCursor(cursor, bankId);
    const { items, nextPosition, resumePosition } = await this.terminalExport.execute(
      bankId,
      position,
      limit,
      mode === 'incremental',
    );
    return {
      items,
      nextCursor: encodeExportCursor(bankId, nextPosition),
      ...(mode === 'incremental' && { resumeCursor: encodeExportCursor(bankId, resumePosition) }),
    };
  }
}
