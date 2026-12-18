import { Module } from '@nestjs/common';
import { SERVICE_CONFIG, type StudentConfig } from '@ibanking/runtime/config';
import {
  STUDENT_READ_PORT,
  type StudentReadPort,
} from './application/ports/dao/student-read.dao.port';
import {
  TUITION_SNAPSHOT_SYNC_PORT,
  type TuitionSnapshotSyncPort,
} from './application/ports/external/tuition-snapshot-sync.port';
import {
  STUDENT_UOW_PORT,
  type StudentUnitOfWork,
} from './application/ports/transactions/student.unit-of-work.port';
import {
  BulkImportStudentsHandler,
  ClearStudentsHandler,
  CreateStudentHandler,
  DeleteStudentHandler,
  UpdateStudentHandler,
} from './application/commands';
import { FindStudentHandler } from './application/queries/find-student.handler';
import { ListStudentsHandler } from './application/queries/list-students.handler';
import { TuitionSnapshotSyncClient } from './infrastructure/clients/tuition-snapshot-sync.client';
import { PrismaStudentDao } from './infrastructure/persistence/dao/prisma-student.dao';
import { PrismaStudentUnitOfWork } from './infrastructure/persistence/transactions/prisma-student.unit-of-work';
import { PartnerAuthGuard } from './presentation/http/partner-auth.guard';
import { StudentAdminController } from './presentation/http/student-admin.controller';
import { StudentController } from './presentation/http/student.controller';

@Module({
  controllers: [StudentController, StudentAdminController],
  providers: [
    PartnerAuthGuard,
    PrismaStudentDao,
    PrismaStudentUnitOfWork,
    TuitionSnapshotSyncClient,
    { provide: STUDENT_READ_PORT, useExisting: PrismaStudentDao },
    { provide: STUDENT_UOW_PORT, useExisting: PrismaStudentUnitOfWork },
    { provide: TUITION_SNAPSHOT_SYNC_PORT, useExisting: TuitionSnapshotSyncClient },
    {
      provide: FindStudentHandler,
      inject: [STUDENT_READ_PORT],
      useFactory: (reader: StudentReadPort) => new FindStudentHandler(reader),
    },
    {
      provide: ListStudentsHandler,
      inject: [STUDENT_READ_PORT],
      useFactory: (reader: StudentReadPort) => new ListStudentsHandler(reader),
    },
    {
      provide: CreateStudentHandler,
      inject: [STUDENT_UOW_PORT, TUITION_SNAPSHOT_SYNC_PORT],
      useFactory: (uow: StudentUnitOfWork, tuitionSync: TuitionSnapshotSyncPort) =>
        new CreateStudentHandler(uow, tuitionSync),
    },
    {
      provide: UpdateStudentHandler,
      inject: [STUDENT_UOW_PORT, TUITION_SNAPSHOT_SYNC_PORT],
      useFactory: (uow: StudentUnitOfWork, tuitionSync: TuitionSnapshotSyncPort) =>
        new UpdateStudentHandler(uow, tuitionSync),
    },
    {
      provide: BulkImportStudentsHandler,
      inject: [STUDENT_UOW_PORT, TUITION_SNAPSHOT_SYNC_PORT],
      useFactory: (uow: StudentUnitOfWork, tuitionSync: TuitionSnapshotSyncPort) =>
        new BulkImportStudentsHandler(uow, tuitionSync),
    },
    {
      provide: DeleteStudentHandler,
      inject: [STUDENT_UOW_PORT, SERVICE_CONFIG],
      useFactory: (uow: StudentUnitOfWork, config: StudentConfig) =>
        new DeleteStudentHandler(
          uow,
          config.FIXTURE_ADMIN_ENABLED && config.NODE_ENV !== 'production',
        ),
    },
    {
      provide: ClearStudentsHandler,
      inject: [STUDENT_UOW_PORT, SERVICE_CONFIG],
      useFactory: (uow: StudentUnitOfWork, config: StudentConfig) =>
        new ClearStudentsHandler(
          uow,
          config.FIXTURE_ADMIN_ENABLED && config.NODE_ENV !== 'production',
        ),
    },
  ],
})
export class StudentsModule {}
