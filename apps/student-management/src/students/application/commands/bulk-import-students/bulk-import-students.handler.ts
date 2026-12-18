import { Student } from '../../../domain/student';
import type { TuitionSnapshotSyncPort } from '../../ports/external/tuition-snapshot-sync.port';
import type {
  StudentImportTransaction,
  StudentUnitOfWork,
} from '../../ports/transactions/student.unit-of-work.port';
import type { StudentBulkImportSummary } from '../../student-profile';
import type { BulkImportStudentsCommand } from './bulk-import-students.command';

export class BulkImportStudentsHandler {
  constructor(
    private readonly uow: Pick<StudentUnitOfWork, 'inImportTransaction'>,
    private readonly tuitionSync?: TuitionSnapshotSyncPort,
  ) {}

  async execute(command: BulkImportStudentsCommand): Promise<StudentBulkImportSummary> {
    const students = command.students.map((entry) => Student.create(entry));
    if (!students.length) return { createdCount: 0, updatedCount: 0, unchangedCount: 0, items: [] };

    const summary = await this.uow.inImportTransaction((tx) => this.import(tx, students));
    if (summary.createdCount > 0 || summary.updatedCount > 0) {
      await this.tuitionSync?.pushSnapshots(summary.items);
    }
    return summary;
  }

  private async import(
    tx: StudentImportTransaction,
    candidates: readonly Student[],
  ): Promise<StudentBulkImportSummary> {
    const firstByMssv = new Map<string, Student>();
    for (const candidate of candidates) {
      if (!firstByMssv.has(candidate.mssv)) firstByMssv.set(candidate.mssv, candidate);
    }
    const ids = [...firstByMssv.keys()].sort();
    const stored = new Map((await tx.lockStudents(ids)).map((profile) => [profile.mssv, profile]));
    const missingIds = ids.filter((mssv) => !stored.has(mssv));
    const inserted = missingIds.length
      ? await tx.insertMissing(missingIds.map((mssv) => firstByMssv.get(mssv)!))
      : [];
    const uncountedCreates = new Set(inserted.map((profile) => profile.mssv));
    for (const profile of inserted) stored.set(profile.mssv, profile);
    const racedIds = missingIds.filter((mssv) => !uncountedCreates.has(mssv));
    if (racedIds.length) {
      for (const profile of await tx.lockStudents(racedIds)) stored.set(profile.mssv, profile);
    }

    let updatedCount = 0;
    let unchangedCount = 0;
    const revised = new Map<string, Student>();
    for (const candidate of candidates) {
      if (uncountedCreates.delete(candidate.mssv)) continue;
      const profile = stored.get(candidate.mssv);
      if (!profile) throw new Error('Student disappeared during the import transaction');
      const student = revised.get(candidate.mssv) ?? Student.reconstitute(profile);
      const outcome = student.updateProfile({
        fullName: candidate.fullName,
        faculty: candidate.faculty,
        enrollmentStatus: candidate.enrollmentStatus,
      });
      if (outcome.changed) {
        revised.set(student.mssv, student);
        updatedCount += 1;
      } else {
        unchangedCount += 1;
      }
    }

    if (revised.size) {
      const changed = ids.flatMap((mssv) => {
        const student = revised.get(mssv);
        return student ? [student] : [];
      });
      const saved = await tx.saveProfiles(changed);
      if (saved.length !== revised.size)
        throw new Error('Student import did not save every updated profile');
      for (const profile of saved) stored.set(profile.mssv, profile);
    }
    return {
      createdCount: inserted.length,
      updatedCount,
      unchangedCount,
      items: candidates.map((candidate) => stored.get(candidate.mssv)!),
    };
  }
}
