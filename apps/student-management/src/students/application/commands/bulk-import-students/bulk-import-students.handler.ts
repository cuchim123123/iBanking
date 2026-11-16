import { Student } from '../../../domain/student';
import type {
  StudentBulkImportSummary,
  StudentUnitOfWork,
} from '../../ports/transactions/student.unit-of-work.port';
import type { BulkImportStudentsCommand } from './bulk-import-students.command';

export class BulkImportStudentsHandler {
  constructor(private readonly uow: StudentUnitOfWork) {}

  execute(command: BulkImportStudentsCommand): Promise<StudentBulkImportSummary> {
    const students = command.students.map((entry) =>
      Student.create({
        mssv: entry.mssv,
        fullName: entry.fullName,
        faculty: entry.faculty,
        enrollmentStatus: entry.enrollmentStatus,
      }),
    );
    return this.uow.bulkImport(students);
  }
}
