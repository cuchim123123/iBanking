import type { StudentProfile } from '@ibanking/contracts/student';
import { StudentId } from '../../../domain/student-id';
import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import type { UpdateStudentCommand } from './update-student.command';

export type UpdateStudentResult =
  { kind: 'updated'; student: StudentProfile } | { kind: 'not_found' };

export class UpdateStudentHandler {
  constructor(private readonly uow: StudentUnitOfWork) {}

  async execute({ data }: UpdateStudentCommand): Promise<UpdateStudentResult> {
    const studentId = StudentId.from(data.mssv);
    const result = await this.uow.updateStudent(studentId, (student) =>
      student.updateProfile({
        fullName: data.fullName,
        faculty: data.faculty,
        enrollmentStatus: data.enrollmentStatus,
      }),
    );

    if (result.kind === 'not_found') {
      return { kind: 'not_found' };
    }
    return { kind: 'updated', student: result.profile };
  }
}
