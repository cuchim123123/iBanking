import type { StudentProfile } from '../../student-profile';

export const TUITION_SNAPSHOT_SYNC_PORT = Symbol('TUITION_SNAPSHOT_SYNC_PORT');

export interface TuitionSnapshotSyncPort {
  pushSnapshots(profiles: StudentProfile[]): Promise<{ delivered: boolean }>;
}
