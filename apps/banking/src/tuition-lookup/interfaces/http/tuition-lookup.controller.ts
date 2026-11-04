import { Controller, Get, Headers, Param } from '@nestjs/common';
import { studentIdSchema } from '../../../../../../packages/contracts/tuition';
import { apiError } from '../../../../../../packages/runtime/http-errors';
import { Authentication } from '../../../customers/infrastructure/authentication';
import { authenticatedPayer } from '../../../customers/interfaces/http/payer';
import { TuitionQueryHandler } from '../../application/queries/tuition-query.handler';

@Controller('api/v1/students')
export class TuitionLookupController {
  constructor(
    private readonly tuition: TuitionQueryHandler,
    private readonly auth: Authentication,
  ) {}

  @Get(':studentId/tuition')
  async lookup(@Param('studentId') studentId: string, @Headers('authorization') authorization?: string) {
    await authenticatedPayer(this.auth, authorization);
    const input = studentIdSchema.safeParse(studentId);
    if (!input.success) throw apiError(400, 'VALIDATION_ERROR', 'Enter a valid student ID');
    const result = await this.tuition.execute(input.data);
    if (result.kind === 'unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tuition lookup is temporarily unavailable');
    }
    if (result.kind === 'missing') throw apiError(404, result.code, 'Student or tuition obligation not found');
    return result.tuition;
  }

}
