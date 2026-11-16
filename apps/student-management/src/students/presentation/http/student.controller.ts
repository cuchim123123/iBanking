import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import type { StudentProfile } from '@ibanking/contracts/student';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { StudentQueryHandler } from '../../application/queries/student-queries.handler';
import { PartnerAuthGuard } from './partner-auth.guard';

@Controller('v1/students')
@UseGuards(PartnerAuthGuard)
export class StudentController {
  constructor(private readonly queries: StudentQueryHandler) {}

  @Get(':mssv')
  async findByMssv(
    @Param('mssv', new ZodValidationPipe(studentIdSchema, 'Invalid student identifier'))
    mssv: string,
  ): Promise<StudentProfile> {
    const student = await this.queries.findByMssv(mssv);
    if (!student) {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student does not exist');
    }
    return student;
  }
}
