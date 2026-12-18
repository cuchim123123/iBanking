import { describe, expect, it, vi } from 'vitest';
import type { StudentImportTransaction } from '../../ports/transactions/student.unit-of-work.port';
import { BulkImportStudentsCommand } from './bulk-import-students.command';
import { BulkImportStudentsHandler } from './bulk-import-students.handler';

describe('BulkImportStudentsHandler', () => {
  it('pushes imported snapshots to Tuition only when rows are created or updated', async () => {
    const pushSnapshots = vi.fn().mockResolvedValue(undefined);
    const items = [
      {
        mssv: '522H0091',
        fullName: 'Nguyen Van X',
        faculty: 'Computer Science',
        enrollmentStatus: 'ACTIVE' as const,
        studentVersion: 1,
        updatedAt: '2026-11-16T02:00:00.000000Z',
      },
    ];
    const asUnitOfWork = (tx: StudentImportTransaction) => ({
      inImportTransaction: <T>(work: (transaction: StudentImportTransaction) => Promise<T>) =>
        work(tx),
    });
    const uow = asUnitOfWork({
      lockStudents: vi.fn().mockResolvedValue([]),
      insertMissing: vi.fn().mockResolvedValue(items),
      saveProfiles: vi.fn(),
    });

    const handler = new BulkImportStudentsHandler(uow, { pushSnapshots });
    const summary = await handler.execute(
      new BulkImportStudentsCommand([
        { mssv: '522h0091', fullName: 'Nguyen Van X', faculty: 'Computer Science' },
      ]),
    );

    expect(summary.createdCount).toBe(1);
    expect(pushSnapshots).toHaveBeenCalledWith(items);

    const unchangedUow = asUnitOfWork({
      lockStudents: vi.fn().mockResolvedValue(items),
      insertMissing: vi.fn(),
      saveProfiles: vi.fn(),
    });
    await new BulkImportStudentsHandler(unchangedUow, { pushSnapshots }).execute(
      new BulkImportStudentsCommand([
        { mssv: '522H0091', fullName: 'Nguyen Van X', faculty: 'Computer Science' },
      ]),
    );
    expect(pushSnapshots).toHaveBeenCalledTimes(1);
  });
});
