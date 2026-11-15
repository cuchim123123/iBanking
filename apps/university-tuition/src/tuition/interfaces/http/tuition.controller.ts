import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { TuitionLookupHandler } from '../../application/queries/tuition-lookup.handler';
import { PartnerAuthGuard } from './partner-auth.guard';

@Controller('v1')
@UseGuards(PartnerAuthGuard)
export class TuitionController {
  constructor(private readonly handler: TuitionLookupHandler) {}

  @Get('obligations/:id')
  async byObligation(
    @Param('id', new ZodValidationPipe(z.uuid(), 'Invalid obligation ID')) id: string,
  ) {
    const result = await this.handler.byObligation(id);
    if (result.kind === 'missing') throw apiError(404, result.code, 'Tuition obligation not found');
    return result.obligation;
  }

  @Get('students/:studentId/tuition')
  async lookup(
    @Param('studentId', new ZodValidationPipe(studentIdSchema, 'Enter a valid student ID'))
    studentId: string,
  ) {
    const result = await this.handler.execute(studentId);
    if (result.kind === 'missing') {
      throw apiError(404, result.code, 'Student or tuition obligation not found');
    }
    return result.obligation;
  }
}
