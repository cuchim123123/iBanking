import type { EnrollmentStatus } from '../../../domain/entities/student.entity';

export class BulkImportStudentsCommand {
  constructor(
    readonly students: Array<{
      readonly mssv: string;
      readonly fullName: string;
      readonly faculty?: string;
      readonly enrollmentStatus?: EnrollmentStatus;
    }>,
  ) {}
}
