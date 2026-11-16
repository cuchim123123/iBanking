import { Body, Controller, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import {
  bulkImportStudentsRequestSchema,
  createStudentRequestSchema,
  updateStudentRequestSchema,
  type BulkImportStudentsRequest,
  type CreateStudentRequest,
  type StudentListResponse,
  type StudentProfile,
  type UpdateStudentRequest,
} from '@ibanking/contracts/student';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  BulkImportStudentsCommand,
  BulkImportStudentsHandler,
  CreateStudentCommand,
  CreateStudentHandler,
  UpdateStudentCommand,
  UpdateStudentHandler,
} from '../../application/commands';
import type { StudentBulkImportSummary } from '../../application/ports/transactions/student.unit-of-work.port';
import { StudentQueryHandler } from '../../application/queries/student-queries.handler';

@Controller('v1/admin/students')
@UseGuards(AdminAuthGuard)
export class StudentAdminController {
  constructor(
    private readonly queries: StudentQueryHandler,
    private readonly createStudentHandler: CreateStudentHandler,
    private readonly updateStudentHandler: UpdateStudentHandler,
    private readonly bulkImportHandler: BulkImportStudentsHandler,
  ) {}

  @Get()
  async list(): Promise<StudentListResponse> {
    return { items: await this.queries.listStudents() };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Body(new ZodValidationPipe(createStudentRequestSchema, 'Invalid student details'))
    body: CreateStudentRequest,
  ): Promise<StudentProfile> {
    const result = await this.createStudentHandler.execute(new CreateStudentCommand(body));
    if (result.kind === 'student_exists') {
      throw apiError(409, 'STUDENT_EXISTS', 'A student with this MSSV already exists');
    }
    return result.student;
  }

  @Post('import')
  @HttpCode(200)
  bulkImport(
    @Body(new ZodValidationPipe(bulkImportStudentsRequestSchema, 'Invalid bulk import payload'))
    body: BulkImportStudentsRequest,
  ): Promise<StudentBulkImportSummary> {
    return this.bulkImportHandler.execute(new BulkImportStudentsCommand(body.students));
  }

  @Patch(':mssv')
  async update(
    @Param('mssv', new ZodValidationPipe(studentIdSchema, 'Invalid student identifier'))
    mssv: string,
    @Body(new ZodValidationPipe(updateStudentRequestSchema, 'Invalid student update payload'))
    body: UpdateStudentRequest,
  ): Promise<StudentProfile> {
    const result = await this.updateStudentHandler.execute(
      new UpdateStudentCommand({ mssv, ...body }),
    );
    if (result.kind === 'not_found') {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student does not exist');
    }
    return result.student;
  }
}
