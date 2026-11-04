import { z } from 'zod';
import { Controller, Get, Headers, Inject, Param } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from '../../../../../../packages/runtime/config';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { studentIdSchema } from '../../../../../../packages/contracts/tuition';
import { TuitionLookupHandler } from '../../application/queries/tuition-lookup.handler';

import { validPartnerToken } from '../../../../../../packages/runtime/partner-identity';

@Controller('v1')
export class TuitionController {
  constructor(
    private readonly handler: TuitionLookupHandler,
    @Inject(SERVICE_CONFIG) private readonly config: ServiceConfig,
  ) {}

  @Get('obligations/:id')
  async byObligation(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    this.authorize(authorization);
    const input = z.uuid().safeParse(id);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid obligation ID');
    const result = await this.handler.byObligation(input.data);
    if (result.kind === 'missing') throw apiError(404, result.code, 'Tuition obligation not found');
    return result.obligation;
  }

  @Get('students/:studentId/tuition')
  async lookup(@Param('studentId') studentId: string, @Headers('authorization') authorization?: string) {
    this.authorize(authorization);
    const input = studentIdSchema.safeParse(studentId);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Enter a valid student ID');
    const result = await this.handler.execute(input.data);
    if (result.kind === 'missing') throw apiError(404, result.code, 'Student or tuition obligation not found');
    return result.obligation;
  }

  private authorize(authorization: string | undefined) {
    if (!validPartnerToken(authorization, this.config.BANK_PARTNER_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Banking partner credentials required');
    }
  }
}
