import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, Inject, Param } from '@nestjs/common';
import { SERVICE_CONFIG, type ServiceConfig } from '../../../../../../packages/runtime/config';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { bearerToken, studentIdSchema } from '../../../../../../packages/contracts/tuition';
import { TuitionLookupHandler } from '../../application/queries/tuition-lookup.handler';

@Controller('v1/students')
export class TuitionController {
  private readonly credential: Buffer;

  constructor(
    private readonly handler: TuitionLookupHandler,
    @Inject(SERVICE_CONFIG) config: ServiceConfig,
  ) {
    this.credential = Buffer.from(config.BANK_PARTNER_TOKEN);
  }

  @Get(':studentId/tuition')
  async lookup(@Param('studentId') studentId: string, @Headers('authorization') authorization?: string) {
    const provided = Buffer.from(bearerToken(authorization) ?? '');
    if (provided.length !== this.credential.length || !timingSafeEqual(provided, this.credential)) {
      throw apiError(401, 'UNAUTHENTICATED', 'Banking partner credentials required');
    }
    const input = studentIdSchema.safeParse(studentId);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Enter a valid student ID');
    const result = await this.handler.execute(input.data);
    if (result.kind === 'missing') throw apiError(404, result.code, 'Student or tuition obligation not found');
    return result.obligation;
  }
}
