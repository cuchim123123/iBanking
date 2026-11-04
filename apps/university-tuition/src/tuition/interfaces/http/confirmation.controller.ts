import { Body, Controller, Get, Headers, Inject, Param, Put, Res } from '@nestjs/common';
import { z } from 'zod';
import { submissionSchema } from '../../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type UniversityConfig } from '../../../../../../packages/runtime/config';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { validPartnerToken } from '../../../../../../packages/runtime/partner-identity';
import { ConfirmationHandler } from '../../application/commands/confirmation.handler';
import { ConfirmationStatusHandler } from '../../application/queries/confirmation-status.handler';

interface ResponseControl {
  status(code: number): void;
  setHeader(name: string, value: string): void;
}

@Controller('v1/banks/:bankId/tuition-confirmations')
export class ConfirmationController {
  constructor(private readonly command: ConfirmationHandler, private readonly query: ConfirmationStatusHandler,
    @Inject(SERVICE_CONFIG) private readonly config: UniversityConfig) {}

  @Put(':paymentId')
  async submit(@Param('bankId') bankId: string, @Param('paymentId') paymentId: string,
    @Headers('authorization') auth: string | undefined, @Body() body: unknown,
    @Res({ passthrough: true }) response: ResponseControl) {
    const result = await this.request(bankId, paymentId, auth, body, false);
    if (result.outcome === 'QUEUED') {
      response.status(202);
      response.setHeader('Location', `/v1/banks/${encodeURIComponent(bankId)}/tuition-confirmations/${paymentId}`);
      response.setHeader('Retry-After', String(Math.ceil(this.config.WORK_INQUIRY_MS / 1000)));
    }
    return result;
  }

  @Put(':paymentId/closure')
  close(@Param('bankId') bankId: string, @Param('paymentId') paymentId: string,
    @Headers('authorization') auth: string | undefined, @Body() body: unknown) {
    return this.request(bankId, paymentId, auth, body, true);
  }

  @Get(':paymentId')
  async inquire(@Param('bankId') bankId: string, @Param('paymentId') paymentId: string,
    @Headers('authorization') auth?: string) {
    const id = this.authorize(bankId, paymentId, auth);
    const result = await this.query.execute(bankId, id);
    if (!result) throw apiError(404, 'OPERATION_NOT_FOUND', 'No University operation is visible');
    return result;
  }

  private authorize(bankId: string, paymentId: string, auth: string | undefined) {
    if (!validPartnerToken(auth, this.config.BANK_PARTNER_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Banking partner credentials required');
    }
    if (bankId !== this.config.PARTNER_BANK_ID) throw apiError(403, 'FORBIDDEN', 'Unknown Banking partner');
    const id = z.uuid().safeParse(paymentId);
    if (!id.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid payment ID');
    return id.data.toLowerCase();
  }

  private async request(bankId: string, paymentId: string, auth: string | undefined, body: unknown, close: boolean) {
    const id = this.authorize(bankId, paymentId, auth);
    const submission = submissionSchema.safeParse(body);
    if (!submission.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid settlement envelope');
    const result = await this.command.execute(bankId, id, submission.data, close);
    if ('error' in result) {
      throw apiError(result.error === 'INVALID_WINDOW' ? 400 : 409, result.error, 'Operation could not be changed');
    }
    return result;
  }
}
