export type SnapshotEnrollmentStatus = 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN';

export interface StudentSnapshotDetails {
  readonly mssv: string;
  readonly fullName: string;
  readonly faculty: string;
  readonly enrollmentStatus: SnapshotEnrollmentStatus;
}

export interface StudentSnapshot extends StudentSnapshotDetails {
  readonly studentVersion: number;
  readonly updatedAt: string;
}
