import { Body, Controller, Get, Inject, Param, Put, Query, Res, UseGuards } from '@nestjs/common';
import { submissionSchema, type Submission } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  CloseConfirmationCommand,
  CloseConfirmationHandler,
  SubmitConfirmationCommand,
  SubmitConfirmationHandler,
} from '../../application/commands';
import type { Admission } from '../../application/ports/transactions/confirmation.unit-of-work.port';
import { ConfirmationStatusHandler } from '../../application/queries/confirmation-status.handler';
import { TerminalExportHandler } from '../../application/queries/terminal-export.handler';
import {
  decodeExportCursor,
  exportLimitQuerySchema,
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
    @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig,
  ) {}

  @Put(':paymentId')
  async submit(
    @Param('bankId') bankId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment ID'))
    paymentId: string,
    @Body(new ZodValidationPipe(submissionSchema, 'Invalid settlement envelope')) body: Submission,
    @Res({ passthrough: true }) response: ResponseControl,
  ) {
    const id = paymentId.toLowerCase();
    const result = unwrapAdmission(
      await this.submitConfirmation.execute(new SubmitConfirmationCommand(bankId, id, body)),
    );
    if (result.outcome === 'QUEUED') {
      response.status(202);
      response.setHeader(
        'Location',
        `/v1/banks/${encodeURIComponent(bankId)}/tuition-confirmations/${id}`,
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
    const id = paymentId.toLowerCase();
    return unwrapAdmission(
      await this.closeConfirmation.execute(new CloseConfirmationCommand(bankId, id, body)),
    );
  }

  @Get(':paymentId')
  async inquire(
    @Param('bankId') bankId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment ID'))
    paymentId: string,
  ) {
    const id = paymentId.toLowerCase();
    const result = await this.query.execute(bankId, id);
    if (!result) throw apiError(404, 'OPERATION_NOT_FOUND', 'No University operation is visible');
    return result;
  }

  @Get()
  async exportResults(
    @Param('bankId') bankId: string,
    @Query('cursor') cursor: unknown,
    @Query('limit', new ZodValidationPipe(exportLimitQuerySchema, 'Invalid export page size'))
    limit: number,
  ) {
    const position = cursor === undefined ? null : decodeExportCursor(cursor, bankId);
    const { items, nextPosition } = await this.terminalExport.execute(bankId, position, limit);
    const nextCursor = nextPosition
      ? Buffer.from(JSON.stringify([1, bankId, nextPosition.upper, nextPosition.after])).toString(
          'base64url',
        )
      : null;
    return { items, nextCursor };
  }
}
