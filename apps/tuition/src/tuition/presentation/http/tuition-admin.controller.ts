import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  SetStudentObligationCommand,
  SetStudentObligationHandler,
} from '../../application/commands';
import { ObligationAdminHandler } from '../../application/queries/obligation-admin.handler';
import {
  adminStudentIdParamSchema,
  setStudentObligationSchema,
  type SetStudentObligationDto,
} from './dto/tuition-admin.dto';

@Controller('v1/admin')
@UseGuards(AdminAuthGuard)
export class TuitionAdminController {
  constructor(
    private readonly reader: ObligationAdminHandler,
    private readonly setObligationHandler: SetStudentObligationHandler,
  ) {}

  @Get('obligations')
  async listObligations() {
    return { items: await this.reader.list() };
  }

  @Put('students/:mssv/obligation')
  async setObligation(
    @Param('mssv', new ZodValidationPipe(adminStudentIdParamSchema, 'Enter a valid student ID'))
    mssv: string,
    @Body(new ZodValidationPipe(setStudentObligationSchema, 'Enter a positive integer VND amount'))
    body: SetStudentObligationDto,
  ) {
    const result = await this.setObligationHandler.execute(
      new SetStudentObligationCommand({ mssv, amountVnd: body.amountVnd }),
    );
    if (result.kind === 'student_not_found') {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student not found');
    }
    if (result.kind === 'student_service_unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Student directory unavailable');
    }
    return result.student;
  }
}
