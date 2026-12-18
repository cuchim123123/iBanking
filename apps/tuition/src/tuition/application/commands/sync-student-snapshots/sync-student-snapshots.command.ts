import type { StudentSnapshot } from '../../student-snapshot';

export class SyncStudentSnapshotsCommand {
  constructor(readonly students: readonly StudentSnapshot[]) {}
}
