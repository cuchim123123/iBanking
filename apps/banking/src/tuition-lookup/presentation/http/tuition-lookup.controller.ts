import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { JwtAuthGuard } from '../../../customers/presentation/http/jwt-auth.guard';
import { TuitionQueryHandler } from '../../application/queries/tuition-query.handler';
import { studentIdParamSchema } from './dto/tuition-lookup.dto';

@Controller('api/v1/students')
@UseGuards(JwtAuthGuard)
export class TuitionLookupController {
  constructor(private readonly tuition: TuitionQueryHandler) {}

  @Get(':studentId/tuition')
  async lookup(
    @Param('studentId', new ZodValidationPipe(studentIdParamSchema, 'Enter a valid student ID'))
    studentId: string,
  ) {
    const result = await this.tuition.execute(studentId);
    if (result.kind === 'unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tuition lookup is temporarily unavailable');
    }
    if (result.kind === 'missing')
      throw apiError(404, result.code, 'Student or tuition obligation not found');
    return result.tuition;
  }
}
