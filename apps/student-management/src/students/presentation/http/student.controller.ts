import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import type { StudentListResponse, StudentProfile } from '@ibanking/contracts/student';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { z } from 'zod';
import { StudentQueryHandler } from '../../application/queries/student-queries.handler';
import { PartnerAuthGuard } from './partner-auth.guard';

const listStudentsQuerySchema = z.strictObject({
  updatedAfter: z.iso.datetime({ offset: true }).optional(),
});

type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;

@Controller('v1/students')
@UseGuards(PartnerAuthGuard)
export class StudentController {
  constructor(private readonly queries: StudentQueryHandler) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listStudentsQuerySchema, 'Invalid student query parameters'))
    query: ListStudentsQuery,
  ): Promise<StudentListResponse> {
    return {
      items: await this.queries.listStudents({
        ...(query.updatedAfter ? { updatedAfter: query.updatedAfter } : {}),
      }),
    };
  }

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
