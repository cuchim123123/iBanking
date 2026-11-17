import type { StudentProfile } from '@ibanking/contracts/student';
import { StudentId } from '../../../domain/student-id';
import type { TuitionSnapshotSyncPort } from '../../ports/external/tuition-snapshot-sync.port';
import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import type { UpdateStudentCommand } from './update-student.command';

export type UpdateStudentResult =
  { kind: 'updated'; student: StudentProfile } | { kind: 'not_found' };

export class UpdateStudentHandler {
  constructor(
    private readonly uow: StudentUnitOfWork,
    private readonly tuitionSync?: TuitionSnapshotSyncPort,
  ) {}

  async execute({ data }: UpdateStudentCommand): Promise<UpdateStudentResult> {
    const studentId = StudentId.from(data.mssv);
    let changed = false;
    const result = await this.uow.updateStudent(studentId, (student) => {
      const outcome = student.updateProfile({
        fullName: data.fullName,
        faculty: data.faculty,
        enrollmentStatus: data.enrollmentStatus,
      });
      changed = outcome.changed;
      return outcome;
    });

    if (result.kind === 'not_found') {
      return { kind: 'not_found' };
    }
    if (changed) {
      await this.tuitionSync?.pushSnapshots([result.profile]);
    }
    return { kind: 'updated', student: result.profile };
  }
}
