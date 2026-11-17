import type { StudentProfile } from '@ibanking/contracts/student';
import { Student } from '../../../domain/student';
import type { TuitionSnapshotSyncPort } from '../../ports/external/tuition-snapshot-sync.port';
import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import type { CreateStudentCommand } from './create-student.command';

export type CreateStudentResult =
  { kind: 'created'; student: StudentProfile } | { kind: 'student_exists' };

export class CreateStudentHandler {
  constructor(
    private readonly uow: StudentUnitOfWork,
    private readonly tuitionSync?: TuitionSnapshotSyncPort,
  ) {}

  async execute({ data }: CreateStudentCommand): Promise<CreateStudentResult> {
    const student = Student.create({
      mssv: data.mssv,
      fullName: data.fullName,
      faculty: data.faculty,
      enrollmentStatus: data.enrollmentStatus,
    });

    const result = await this.uow.createStudent(student);
    if (result.kind === 'already_exists') {
      return { kind: 'student_exists' };
    }
    await this.tuitionSync?.pushSnapshots([result.profile]);
    return { kind: 'created', student: result.profile };
  }
}
