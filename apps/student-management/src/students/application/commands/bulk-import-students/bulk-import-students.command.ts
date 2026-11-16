import type { EnrollmentStatus } from '@ibanking/contracts/student';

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
