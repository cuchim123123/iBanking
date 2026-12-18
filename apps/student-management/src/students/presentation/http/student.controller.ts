import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import type {
  StudentListResponse,
  StudentPageResponse,
  StudentProfile,
} from '@ibanking/contracts/student';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { FindStudentHandler } from '../../application/queries/find-student.handler';
import { ListStudentsHandler } from '../../application/queries/list-students.handler';
import { type ListStudentsQuery, listStudentsQuerySchema } from './dto/student.dto';
import { PartnerAuthGuard } from './partner-auth.guard';

@Controller('v1/students')
@UseGuards(PartnerAuthGuard)
export class StudentController {
  constructor(
    private readonly findStudent: FindStudentHandler,
    private readonly listStudents: ListStudentsHandler,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listStudentsQuerySchema, 'Invalid student query parameters'))
    query: ListStudentsQuery,
  ): Promise<StudentListResponse | StudentPageResponse> {
    const page = await this.listStudents.execute(query);
    return query.limit === undefined ? { items: page.items } : page;
  }

  @Get(':mssv')
  async findByMssv(
    @Param('mssv', new ZodValidationPipe(studentIdSchema, 'Invalid student identifier'))
    mssv: string,
  ): Promise<StudentProfile> {
    const student = await this.findStudent.execute(mssv);
    if (!student) {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student does not exist');
    }
    return student;
  }
}
