import type { EnrollmentStatus } from '@ibanking/contracts/student';

export class CreateStudentCommand {
  constructor(
    readonly data: {
      readonly mssv: string;
      readonly fullName: string;
      readonly faculty?: string;
      readonly enrollmentStatus?: EnrollmentStatus;
    },
  ) {}
}
