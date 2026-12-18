import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../../database/prisma.service';
import { BulkImportStudentsCommand } from '../../../application/commands/bulk-import-students/bulk-import-students.command';
import { BulkImportStudentsHandler } from '../../../application/commands/bulk-import-students/bulk-import-students.handler';
import { PrismaStudentUnitOfWork } from './prisma-student.unit-of-work';

describe('PrismaStudentUnitOfWork', () => {
  it('locks existing rows in ascending MSSV order, merges concurrently raced inserts without 23505, and preserves input order', async () => {
    const lockedBatches: string[][] = [];
    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        if (sql.includes('WHERE mssv = ANY(')) {
          const batch = values[0] as string[];
          lockedBatches.push(batch);
          if (lockedBatches.length === 1) {
            // Initial batch lock: only 522H0001 exists so far.
            return [
              {
                mssv: '522H0001',
                fullName: 'Existing One',
                faculty: 'IT',
                enrollmentStatus: 'ACTIVE',
                studentVersion: '1',
                updatedAtUs: '2026-11-17T01:00:00.000000Z',
              },
            ];
          }
          // Second batch lock for raced 522H0002 (concurrently inserted by another request during ON CONFLICT DO NOTHING).
          return [
            {
              mssv: '522H0002',
              fullName: 'Raced Two Old',
              faculty: 'IT',
              enrollmentStatus: 'ACTIVE',
              studentVersion: '1',
              updatedAtUs: '2026-11-17T01:00:01.000000Z',
            },
          ];
        }
        if (sql.includes('INSERT INTO students')) {
          // Simulate 522H0003 inserted by us, while 522H0002 conflicted (concurrently inserted by another transaction).
          return [
            {
              mssv: '522H0003',
              fullName: 'New Three',
              faculty: 'CS',
              enrollmentStatus: 'ACTIVE',
              studentVersion: '1',
              updatedAtUs: '2026-11-17T01:00:02.000000Z',
            },
          ];
        }
        if (sql.includes('UPDATE students s')) {
          return [
            {
              mssv: '522H0002',
              fullName: 'Raced Two Updated',
              faculty: 'IT',
              enrollmentStatus: 'ACTIVE',
              studentVersion: '2',
              updatedAtUs: '2026-11-17T01:00:03.000000Z',
            },
          ];
        }
        return [];
      }),
    };

    const prisma = {
      $transaction: vi.fn(async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx)),
    } as unknown as PrismaService;

    const uow = new PrismaStudentUnitOfWork(prisma);
    // Pass items in reverse MSSV order [522H0003, 522H0002, 522H0001]
    const summary = await new BulkImportStudentsHandler(uow).execute(
      new BulkImportStudentsCommand([
        { mssv: '522H0003', fullName: 'New Three', faculty: 'CS' },
        { mssv: '522H0002', fullName: 'Raced Two Updated', faculty: 'IT' },
        { mssv: '522H0001', fullName: 'Existing One', faculty: 'IT' },
      ]),
    );

    expect(lockedBatches[0]).toEqual(['522H0001', '522H0002', '522H0003']);
    expect(lockedBatches[1]).toEqual(['522H0002']);
    expect(summary.createdCount).toBe(1);
    expect(summary.updatedCount).toBe(1);
    expect(summary.unchangedCount).toBe(1);
    expect(summary.items.map((i) => i.mssv)).toEqual(['522H0003', '522H0002', '522H0001']);
  });
});
