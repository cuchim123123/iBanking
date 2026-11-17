import { Student } from '../../../domain/student';
import type { TuitionSnapshotSyncPort } from '../../ports/external/tuition-snapshot-sync.port';
import type {
  StudentBulkImportSummary,
  StudentUnitOfWork,
} from '../../ports/transactions/student.unit-of-work.port';
import type { BulkImportStudentsCommand } from './bulk-import-students.command';

export class BulkImportStudentsHandler {
  constructor(
    private readonly uow: StudentUnitOfWork,
    private readonly tuitionSync?: TuitionSnapshotSyncPort,
  ) {}

  async execute(command: BulkImportStudentsCommand): Promise<StudentBulkImportSummary> {
    const students = command.students.map((entry) =>
      Student.create({
        mssv: entry.mssv,
        fullName: entry.fullName,
        faculty: entry.faculty,
        enrollmentStatus: entry.enrollmentStatus,
      }),
    );
    const summary = await this.uow.bulkImport(students);
    if (summary.items.length > 0 && (summary.createdCount > 0 || summary.updatedCount > 0)) {
      await this.tuitionSync?.pushSnapshots(summary.items);
    }
    return summary;
  }
}
