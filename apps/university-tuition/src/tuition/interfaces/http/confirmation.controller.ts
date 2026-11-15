import { Body, Controller, Get, Param, Put, Query, Res, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { submissionSchema, type Submission } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { Inject } from '@nestjs/common';
import {
  CloseConfirmationCommand,
  CloseConfirmationHandler,
  SubmitConfirmationCommand,
  SubmitConfirmationHandler,
} from '../../application/commands';
import type { Admission } from '../../application/ports/confirmation.ports';
import type { ExportPosition } from '../../application/ports/terminal-export-read.port';
import { ConfirmationStatusHandler } from '../../application/queries/confirmation-status.handler';
import { TerminalExportHandler } from '../../application/queries/terminal-export.handler';
import { PartnerAuthGuard } from './partner-auth.guard';

const paymentIdSchema = z.uuid();
const positionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n));
const cursorSchema = z.tuple([z.literal(1), z.string(), positionSchema, positionSchema]);

function decodeCursor(value: unknown, bankId: string): ExportPosition {
  try {
    const encoded = z
      .string()
      .max(512)
      .regex(/^[A-Za-z0-9_-]+$/)
      .parse(value);
    const [, scope, upper, after] = cursorSchema.parse(
      JSON.parse(Buffer.from(encoded, 'base64url').toString()),
    );
    if (scope === bankId && BigInt(after) <= BigInt(upper)) return { upper, after };
  } catch {
    // All malformed cursors use the same partner error.
  }
  throw apiError(400, 'VALIDATION_ERROR', 'Invalid export cursor');
}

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
    @Param('paymentId', new ZodValidationPipe(paymentIdSchema, 'Invalid payment ID'))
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
    @Param('paymentId', new ZodValidationPipe(paymentIdSchema, 'Invalid payment ID'))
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
    @Param('paymentId', new ZodValidationPipe(paymentIdSchema, 'Invalid payment ID'))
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
    @Query(
      'limit',
      new ZodValidationPipe(
        z.union([
          z.undefined().transform(() => 50),
          z
            .string()
            .regex(/^[1-9][0-9]{0,2}$/)
            .transform(Number)
            .pipe(z.number().max(100)),
        ]),
        'Invalid export page size',
      ),
    )
    limit: number,
  ) {
    const position = cursor === undefined ? null : decodeCursor(cursor, bankId);
    const { items, nextPosition } = await this.terminalExport.execute(bankId, position, limit);
    const nextCursor = nextPosition
      ? Buffer.from(JSON.stringify([1, bankId, nextPosition.upper, nextPosition.after])).toString(
          'base64url',
        )
      : null;
    return { items, nextCursor };
  }
}
