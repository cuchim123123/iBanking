import type { StudentProfile } from '@ibanking/contracts/student';

export class SyncStudentSnapshotsCommand {
  constructor(readonly students: StudentProfile[]) {}
}
