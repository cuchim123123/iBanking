import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  ClearStudentSnapshotsCommand,
  ClearStudentSnapshotsHandler,
  DeleteStudentObligationCommand,
  DeleteStudentObligationHandler,
  DeleteStudentSnapshotCommand,
  DeleteStudentSnapshotHandler,
  MarkStudentObligationPaidCommand,
  MarkStudentObligationPaidHandler,
  ReconcileStudentSnapshotsCommand,
  ReconcileStudentSnapshotsHandler,
  SetStudentObligationCommand,
  SetStudentObligationHandler,
} from '../../application/commands';
import { ListAdminObligationsHandler } from '../../application/queries/list-admin-obligations.handler';
import { InspectTuitionDurabilityHandler } from '../../application/queries/inspect-tuition-durability.handler';
import {
  adminStudentIdParamSchema,
  obligationTargetSchema,
  setStudentObligationSchema,
  tuitionDurabilityQuerySchema,
  type SetStudentObligationDto,
  type ObligationTargetDto,
  type TuitionDurabilityQueryDto,
} from './dto/tuition-admin.dto';

@Controller('v1/admin')
@UseGuards(AdminAuthGuard)
export class TuitionAdminController {
  constructor(
    private readonly listAdminObligations: ListAdminObligationsHandler,
    private readonly inspectTuitionDurability: InspectTuitionDurabilityHandler,
    private readonly setObligationHandler: SetStudentObligationHandler,
    private readonly reconcileHandler: ReconcileStudentSnapshotsHandler,
    private readonly deleteSnapshotHandler: DeleteStudentSnapshotHandler,
    private readonly clearSnapshotsHandler: ClearStudentSnapshotsHandler,
    private readonly deleteObligationHandler: DeleteStudentObligationHandler,
    private readonly markObligationPaidHandler: MarkStudentObligationPaidHandler,
  ) {}

  @Get('obligations')
  async listObligations() {
    return { items: await this.listAdminObligations.execute() };
  }

  @Get('durability/tuition')
  async inspectDurability(
    @Query(new ZodValidationPipe(tuitionDurabilityQuerySchema, 'Invalid paymentId query filter'))
    query: TuitionDurabilityQueryDto,
  ) {
    return { items: await this.inspectTuitionDurability.execute(query.paymentId) };
  }

  @Post('students/:mssv/obligation/mark-paid')
  @HttpCode(200)
  async markObligationPaid(
    @Param('mssv', new ZodValidationPipe(adminStudentIdParamSchema, 'Enter a valid student ID'))
    mssv: string,
    @Body(new ZodValidationPipe(obligationTargetSchema, 'Select the obligation and version'))
    expected: ObligationTargetDto,
  ) {
    const result = await this.markObligationPaidHandler.execute(
      new MarkStudentObligationPaidCommand({ mssv, expected }),
    );
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    if (result.kind === 'obligation_conflict') {
      throw apiError(409, 'OBLIGATION_CHANGED', 'The obligation has changed. Refresh the list.');
    }
    return result.student;
  }

  @Put('students/:mssv/obligation')
  async setObligation(
    @Param('mssv', new ZodValidationPipe(adminStudentIdParamSchema, 'Enter a valid student ID'))
    mssv: string,
    @Body(new ZodValidationPipe(setStudentObligationSchema, 'Enter a positive integer VND amount'))
    body: SetStudentObligationDto,
  ) {
    const result = await this.setObligationHandler.execute(
      new SetStudentObligationCommand({ mssv, ...body }),
    );
    if (result.kind === 'student_not_found') {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student not found');
    }
    if (result.kind === 'student_service_unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Student directory unavailable');
    }
    if (result.kind === 'obligation_conflict') {
      throw apiError(409, 'OBLIGATION_CHANGED', 'The obligation has changed. Refresh the list.');
    }
    return result.student;
  }

  @Post('student-snapshots/reconcile')
  @HttpCode(200)
  async reconcileStudentSnapshots() {
    const result = await this.reconcileHandler.execute(new ReconcileStudentSnapshotsCommand());
    if (result.kind === 'student_service_unavailable') {
      throw apiError(503, 'DEPENDENCY_UNAVAILABLE', 'Student directory unavailable');
    }
    return {
      fetched: result.fetched,
      applied: result.applied,
      staleSkipped: result.staleSkipped,
    };
  }

  @Delete('students/:mssv')
  @HttpCode(200)
  async deleteStudent(
    @Param('mssv', new ZodValidationPipe(adminStudentIdParamSchema, 'Enter a valid student ID'))
    mssv: string,
  ): Promise<{ success: boolean; mssv: string }> {
    const result = await this.deleteSnapshotHandler.execute(new DeleteStudentSnapshotCommand(mssv));
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    if (result.kind === 'not_found') {
      throw apiError(404, 'STUDENT_NOT_FOUND', 'Student not found in tuition directory');
    }
    return { success: true, mssv };
  }

  @Delete('students')
  @HttpCode(200)
  async clearAllStudents(): Promise<{ success: boolean; deletedCount: number }> {
    const result = await this.clearSnapshotsHandler.execute(new ClearStudentSnapshotsCommand());
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    return { success: true, deletedCount: result.deletedCount };
  }

  @Delete('students/:mssv/obligation')
  @HttpCode(200)
  async deleteObligation(
    @Param('mssv', new ZodValidationPipe(adminStudentIdParamSchema, 'Enter a valid student ID'))
    mssv: string,
    @Query(new ZodValidationPipe(obligationTargetSchema, 'Select the obligation and version'))
    expected: ObligationTargetDto,
  ): Promise<{ success: boolean; mssv: string }> {
    const result = await this.deleteObligationHandler.execute(
      new DeleteStudentObligationCommand(mssv, expected),
    );
    if (result.kind === 'fixture_only') {
      throw apiError(403, 'FIXTURE_ONLY', 'This operation requires a disposable fixture database');
    }
    if (result.kind === 'obligation_conflict') {
      throw apiError(409, 'OBLIGATION_CHANGED', 'The obligation has changed. Refresh the list.');
    }
    return { success: true, mssv };
  }
}
