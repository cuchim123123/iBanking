import type { EnrollmentStatus } from '../../../domain/entities/student.entity';

export class UpdateStudentCommand {
  constructor(
    readonly data: {
      readonly mssv: string;
      readonly fullName?: string;
      readonly faculty?: string;
      readonly enrollmentStatus?: EnrollmentStatus;
    },
  ) {}
}
