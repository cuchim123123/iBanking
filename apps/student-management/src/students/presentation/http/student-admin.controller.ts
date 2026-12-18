import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  bulkImportStudentsRequestSchema,
  createStudentRequestSchema,
  updateStudentRequestSchema,
  type BulkImportStudentsRequest,
  type CreateStudentRequest,
  type StudentListResponse,
  type StudentPageResponse,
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
  ClearStudentsCommand,
  ClearStudentsHandler,
  CreateStudentCommand,
  CreateStudentHandler,
  DeleteStudentCommand,
  DeleteStudentHandler,
  UpdateStudentCommand,
  UpdateStudentHandler,
} from '../../application/commands';
import type { StudentBulkImportSummary } from '../../application/student-profile';
import { ListStudentsHandler } from '../../application/queries/list-students.handler';
import { listStudentsQuerySchema, type ListStudentsQuery } from './dto/student.dto';

@Controller('v1/admin/students')
@UseGuards(AdminAuthGuard)
export class StudentAdminController {
  constructor(
    private readonly listStudents: ListStudentsHandler,
    private readonly createStudentHandler: CreateStudentHandler,
    private readonly updateStudentHandler: UpdateStudentHandler,
    private readonly bulkImportHandler: BulkImportStudentsHandler,
    private readonly deleteStudentHandler: DeleteStudentHandler,
    private readonly clearStudentsHandler: ClearStudentsHandler,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listStudentsQuerySchema, 'Invalid student query parameters'))
    query: ListStudentsQuery,
  ): Promise<StudentListResponse | StudentPageResponse> {
    const page = await this.listStudents.execute(query);
    return query.limit === undefined ? { items: page.items } : page;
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

  @Delete(':mssv')
  @HttpCode(200)
  async delete(
    @Param('mssv', new ZodValidationPipe(studentIdSchema, 'Invalid student identifier'))
    mssv: string,
  ): Promise<{ success: boolean; mssv: string }> {
    const result = await this.deleteStudentHandler.execute(new DeleteStudentCommand(mssv));
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    if (result.kind === 'not_found') {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student does not exist');
    }
    return { success: true, mssv };
  }

  @Delete()
  @HttpCode(200)
  async clearAll(): Promise<{ success: boolean; deletedCount: number }> {
    const result = await this.clearStudentsHandler.execute(new ClearStudentsCommand());
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    return { success: true, deletedCount: result.deletedCount };
  }
}
