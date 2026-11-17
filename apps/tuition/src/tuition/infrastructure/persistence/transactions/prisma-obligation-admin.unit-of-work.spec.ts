import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../../database/prisma.service';
import { PrismaObligationAdminUnitOfWork } from './prisma-obligation-admin.unit-of-work';

describe('PrismaObligationAdminUnitOfWork', () => {
  it('coalesces duplicate MSSVs by highest version, sorts ascending by MSSV, and retries 40P01 deadlocks', async () => {
    let seenMssvs: string[] = [];
    let seenVersions: bigint[] = [];
    let attempts = 0;

    const tx = {
      $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        seenMssvs = values[0] as string[];
        seenVersions = values[4] as bigint[];
        return 2;
      }),
    };

    const prisma = {
      $transaction: vi.fn(async <T>(fn: (client: typeof tx) => Promise<T>) => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        }
        return fn(tx);
      }),
    } as unknown as PrismaService;

    const uow = new PrismaObligationAdminUnitOfWork(prisma);
    const summary = await uow.syncStudentSnapshots([
      {
        mssv: '522H0009',
        fullName: 'Student Nine',
        faculty: 'CS',
        enrollmentStatus: 'ACTIVE',
        studentVersion: 2,
        updatedAt: '2026-11-17T01:00:00.000000Z',
      },
      {
        mssv: '522H0002',
        fullName: 'Student Two Old',
        faculty: 'IT',
        enrollmentStatus: 'ACTIVE',
        studentVersion: 1,
        updatedAt: '2026-11-17T01:00:00.000000Z',
      },
      {
        mssv: '522H0002',
        fullName: 'Student Two Newer',
        faculty: 'IT',
        enrollmentStatus: 'GRADUATED',
        studentVersion: 4,
        updatedAt: '2026-11-17T01:05:00.000000Z',
      },
    ]);

    expect(attempts).toBe(2);
    expect(seenMssvs).toEqual(['522H0002', '522H0009']);
    expect(seenVersions).toEqual([4n, 2n]);
    expect(summary).toEqual({ received: 3, applied: 2, staleSkipped: 1 });
  });
});
