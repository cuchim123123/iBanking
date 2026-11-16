import { Module } from '@nestjs/common';
import {
  STUDENT_READ_PORT,
  type StudentReadPort,
} from './application/ports/dao/student-read.dao.port';
import {
  STUDENT_UOW_PORT,
  type StudentUnitOfWork,
} from './application/ports/transactions/student.unit-of-work.port';
import {
  BulkImportStudentsHandler,
  CreateStudentHandler,
  UpdateStudentHandler,
} from './application/commands';
import { StudentQueryHandler } from './application/queries/student-queries.handler';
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
    { provide: STUDENT_READ_PORT, useExisting: PrismaStudentDao },
    { provide: STUDENT_UOW_PORT, useExisting: PrismaStudentUnitOfWork },
    {
      provide: StudentQueryHandler,
      inject: [STUDENT_READ_PORT],
      useFactory: (reader: StudentReadPort) => new StudentQueryHandler(reader),
    },
    {
      provide: CreateStudentHandler,
      inject: [STUDENT_UOW_PORT],
      useFactory: (uow: StudentUnitOfWork) => new CreateStudentHandler(uow),
    },
    {
      provide: UpdateStudentHandler,
      inject: [STUDENT_UOW_PORT],
      useFactory: (uow: StudentUnitOfWork) => new UpdateStudentHandler(uow),
    },
    {
      provide: BulkImportStudentsHandler,
      inject: [STUDENT_UOW_PORT],
      useFactory: (uow: StudentUnitOfWork) => new BulkImportStudentsHandler(uow),
    },
  ],
})
export class StudentsModule {}
