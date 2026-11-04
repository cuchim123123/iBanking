import { Body, Controller, Get, Headers, Inject, Param, Put, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { submissionSchema } from '../../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '../../../../../../packages/runtime/config';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { validPartnerToken } from '../../../../../../packages/runtime/partner-identity';
import { CloseConfirmationCommand } from '../../application/commands/close-confirmation/close-confirmation.command';
import { CloseConfirmationHandler } from '../../application/commands/close-confirmation/close-confirmation.handler';
import { SubmitConfirmationCommand } from '../../application/commands/submit-confirmation/submit-confirmation.command';
import { SubmitConfirmationHandler } from '../../application/commands/submit-confirmation/submit-confirmation.handler';
import type { Admission } from '../../application/ports/confirmation.ports';
import { ConfirmationStatusHandler } from '../../application/queries/confirmation-status.handler';
import { TerminalExportHandler, type ExportPosition } from '../../application/queries/terminal-export.handler';

const positionSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/)
  .pipe(z.string().refine(value => BigInt(value) <= 9_223_372_036_854_775_807n));
const cursorSchema = z.tuple([z.literal(1), z.string(), positionSchema, positionSchema]);
const limitSchema = z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100));

function decodeCursor(value: unknown, bankId: string): ExportPosition {
  try {
    const encoded = z.string().max(512).regex(/^[A-Za-z0-9_-]+$/).parse(value);
    const [, scope, upper, after] = cursorSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString()));
    if (scope === bankId && BigInt(after) <= BigInt(upper)) return { upper, after };
  } catch {
    // All malformed cursors use the same partner error.
  }
  throw apiError(400, 'VALIDATION_ERROR', 'Invalid export cursor');
}

interface ResponseControl {
  status(code: number): void;
  setHeader(name: string, value: string): void;
}

function unwrapAdmission(result: Admission) {
  if ('error' in result) {
    throw apiError(result.error === 'INVALID_WINDOW' ? 400 : 409, result.error, 'Operation could not be changed');
  }
  return result;
}

@Controller('v1/banks/:bankId/tuition-confirmations')
export class ConfirmationController {
  constructor(private readonly submitConfirmation: SubmitConfirmationHandler,
    private readonly closeConfirmation: CloseConfirmationHandler, private readonly query: ConfirmationStatusHandler,
    private readonly terminalExport: TerminalExportHandler,
    @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig) {}

  @Put(':paymentId')
  async submit(@Param('bankId') bankId: string, @Param('paymentId') paymentId: string,
    @Headers('authorization') auth: string | undefined, @Body() body: unknown,
    @Res({ passthrough: true }) response: ResponseControl) {
    const { id, submission } = this.request(bankId, paymentId, auth, body);
    const result = unwrapAdmission(await this.submitConfirmation.execute(new SubmitConfirmationCommand(bankId, id, submission)));
    if (result.outcome === 'QUEUED') {
      response.status(202);
      response.setHeader('Location', `/v1/banks/${encodeURIComponent(bankId)}/tuition-confirmations/${paymentId}`);
      response.setHeader('Retry-After', String(Math.ceil(this.config.WORK_INQUIRY_MS / 1000)));
    }
    return result;
  }

  @Put(':paymentId/closure')
  async close(@Param('bankId') bankId: string, @Param('paymentId') paymentId: string,
    @Headers('authorization') auth: string | undefined, @Body() body: unknown) {
    const { id, submission } = this.request(bankId, paymentId, auth, body);
    return unwrapAdmission(await this.closeConfirmation.execute(new CloseConfirmationCommand(bankId, id, submission)));
  }

  @Get(':paymentId')
  async inquire(@Param('bankId') bankId: string, @Param('paymentId') paymentId: string,
    @Headers('authorization') auth?: string) {
    const id = this.authorize(bankId, paymentId, auth);
    const result = await this.query.execute(bankId, id);
    if (!result) throw apiError(404, 'OPERATION_NOT_FOUND', 'No University operation is visible');
    return result;
  }

  @Get()
  async exportResults(@Param('bankId') bankId: string, @Headers('authorization') auth: string | undefined,
    @Query('cursor') cursor: unknown, @Query('limit') rawLimit: unknown) {
    this.authorizeBank(bankId, auth);
    const limit = limitSchema.safeParse(rawLimit ?? '50');
    if (!limit.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid export page size');
    const position = cursor === undefined ? null : decodeCursor(cursor, bankId);
    const { items, nextPosition } = await this.terminalExport.execute(bankId, position, limit.data);
    const nextCursor = nextPosition
      ? Buffer.from(JSON.stringify([1, bankId, nextPosition.upper, nextPosition.after])).toString('base64url')
      : null;
    return { items, nextCursor };
  }

  private authorizeBank(bankId: string, auth: string | undefined) {
    if (!validPartnerToken(auth, this.config.BANK_PARTNER_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Banking partner credentials required');
    }
    if (bankId !== this.config.PARTNER_BANK_ID) throw apiError(403, 'FORBIDDEN', 'Unknown Banking partner');
  }

  private authorize(bankId: string, paymentId: string, auth: string | undefined) {
    this.authorizeBank(bankId, auth);
    const id = z.uuid().safeParse(paymentId);
    if (!id.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid payment ID');
    return id.data.toLowerCase();
  }

  private request(bankId: string, paymentId: string, auth: string | undefined, body: unknown) {
    const id = this.authorize(bankId, paymentId, auth);
    const submission = submissionSchema.safeParse(body);
    if (!submission.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid settlement envelope');
    return { id, submission: submission.data };
  }
}
