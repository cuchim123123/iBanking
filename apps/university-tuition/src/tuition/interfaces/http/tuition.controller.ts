import { z } from 'zod';
import { Controller, Get, Headers, Inject, Param } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { validPartnerToken } from '@ibanking/runtime/partner-identity';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { TuitionLookupHandler } from '../../application/queries/tuition-lookup.handler';

@Controller('v1')
export class TuitionController {
  constructor(
    private readonly handler: TuitionLookupHandler,
    @Inject(SERVICE_CONFIG) private readonly config: ServiceConfig,
  ) {}

  @Get('obligations/:id')
  async byObligation(
    @Param('id', new ZodValidationPipe(z.uuid(), 'Invalid obligation ID')) id: string,
    @Headers('authorization') authorization?: string,
  ) {
    this.authorize(authorization);
    const result = await this.handler.byObligation(id);
    if (result.kind === 'missing') throw apiError(404, result.code, 'Tuition obligation not found');
    return result.obligation;
  }

  @Get('students/:studentId/tuition')
  async lookup(
    @Param('studentId', new ZodValidationPipe(studentIdSchema, 'Enter a valid student ID'))
    studentId: string,
    @Headers('authorization') authorization?: string,
  ) {
    this.authorize(authorization);
    const result = await this.handler.execute(studentId);
    if (result.kind === 'missing')
      throw apiError(404, result.code, 'Student or tuition obligation not found');
    return result.obligation;
  }

  private authorize(authorization: string | undefined) {
    if (!validPartnerToken(authorization, this.config.BANK_PARTNER_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Banking partner credentials required');
    }
  }
}
