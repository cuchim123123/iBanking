import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { CurrentUser } from './current-user.decorator';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LookupStudentTuitionHandler } from '../../application/queries/lookup-student-tuition/lookup-student-tuition.handler';

@Controller('api/v1/students')
@UseGuards(JwtAuthGuard)
export class TuitionLookupController {
  constructor(private readonly lookupHandler: LookupStudentTuitionHandler) {}

  @Get(':studentId/tuition')
  async lookup(
    @Param('studentId', new ZodValidationPipe(studentIdSchema, 'Enter a valid student ID'))
    studentId: string,
    @CurrentUser() payerId?: string,
  ) {
    const result = await this.lookupHandler.execute(studentId, payerId);
    if (result.kind === 'unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tuition lookup is temporarily unavailable');
    }
    if (result.kind === 'missing') {
      throw apiError(404, result.code, 'Student or tuition obligation not found');
    }
    return result.tuition;
  }
}
