import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { JwtAuthGuard } from './jwt-auth.guard';
import {
  UNIVERSITY_CLIENT_PORT,
  type UniversityClientPort,
} from '../../application/ports/payment.ports';

@Controller('api/v1/students')
@UseGuards(JwtAuthGuard)
export class TuitionLookupController {
  constructor(
    @Inject(UNIVERSITY_CLIENT_PORT)
    private readonly universityClient: UniversityClientPort,
  ) {}

  @Get(':studentId/tuition')
  async lookup(
    @Param('studentId', new ZodValidationPipe(studentIdSchema, 'Enter a valid student ID'))
    studentId: string,
  ) {
    if (!this.universityClient.lookupStudentTuition) {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tuition lookup not supported');
    }
    const result = await this.universityClient.lookupStudentTuition(studentId);
    if (result.kind === 'unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tuition lookup is temporarily unavailable');
    }
    if (result.kind === 'missing') {
      throw apiError(404, result.code, 'Student or tuition obligation not found');
    }
    return result.tuition;
  }
}
