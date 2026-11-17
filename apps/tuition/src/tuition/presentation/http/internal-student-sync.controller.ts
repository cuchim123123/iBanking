import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import {
  syncStudentSnapshotsRequestSchema,
  type StudentSnapshotSyncSummary,
  type SyncStudentSnapshotsRequest,
} from '@ibanking/contracts/student';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  SyncStudentSnapshotsCommand,
  SyncStudentSnapshotsHandler,
} from '../../application/commands';
import { PartnerAuthGuard } from './partner-auth.guard';

@Controller('internal/v1/student-snapshots')
@UseGuards(PartnerAuthGuard)
export class InternalStudentSyncController {
  constructor(private readonly syncHandler: SyncStudentSnapshotsHandler) {}

  @Post('sync')
  @HttpCode(200)
  sync(
    @Body(
      new ZodValidationPipe(syncStudentSnapshotsRequestSchema, 'Invalid student snapshots payload'),
    )
    body: SyncStudentSnapshotsRequest,
  ): Promise<StudentSnapshotSyncSummary> {
    return this.syncHandler.execute(new SyncStudentSnapshotsCommand(body.students));
  }
}
