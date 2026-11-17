import { describe, expect, it, vi } from 'vitest';
import { Student } from '../../../domain/student';
import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import { UpdateStudentCommand } from './update-student.command';
import { UpdateStudentHandler } from './update-student.handler';

describe('UpdateStudentHandler', () => {
  it('returns not_found when student does not exist', async () => {
    const uow = {
      updateStudent: vi.fn().mockResolvedValue({ kind: 'not_found' }),
    } as unknown as StudentUnitOfWork;
    const handler = new UpdateStudentHandler(uow);

    const result = await handler.execute(
      new UpdateStudentCommand({ mssv: 'MISSING1', fullName: 'Someone' }),
    );
    expect(result).toEqual({ kind: 'not_found' });
  });

  it('invokes domain aggregate mutation inside UoW, pushes snapshot to Tuition, and skips push on no-op', async () => {
    const pushSnapshots = vi.fn().mockResolvedValue(undefined);
    const uow = {
      updateStudent: vi.fn(async (_id, mutate) => {
        const student = Student.create({
          mssv: 'DEMO001',
          fullName: 'Old Name',
          faculty: 'IT',
        });
        const delta = mutate(student);
        expect(delta).toEqual({ changed: true, eventType: 'student.status-changed.v1' });
        expect(student.studentVersion).toBe(2);
        return {
          kind: 'updated' as const,
          profile: {
            mssv: student.mssv,
            fullName: student.fullName,
            faculty: student.faculty,
            enrollmentStatus: student.enrollmentStatus,
            studentVersion: student.studentVersion,
            updatedAt: '2026-11-16T01:05:00.000000Z',
          },
        };
      }),
    } as unknown as StudentUnitOfWork;
    const handler = new UpdateStudentHandler(uow, { pushSnapshots });

    const result = await handler.execute(
      new UpdateStudentCommand({
        mssv: 'demo001',
        fullName: 'New Name',
        enrollmentStatus: 'GRADUATED',
      }),
    );

    expect(result).toMatchObject({
      kind: 'updated',
      student: {
        mssv: 'DEMO001',
        fullName: 'New Name',
        enrollmentStatus: 'GRADUATED',
        studentVersion: 2,
      },
    });
    expect(pushSnapshots).toHaveBeenCalledTimes(1);

    const noopUow = {
      updateStudent: vi.fn(async (_id, mutate) => {
        const student = Student.create({
          mssv: 'DEMO001',
          fullName: 'Old Name',
          faculty: 'IT',
        });
        const delta = mutate(student);
        expect(delta.changed).toBe(false);
        return {
          kind: 'updated' as const,
          profile: {
            mssv: student.mssv,
            fullName: student.fullName,
            faculty: student.faculty,
            enrollmentStatus: student.enrollmentStatus,
            studentVersion: student.studentVersion,
            updatedAt: '2026-11-16T01:05:00.000000Z',
          },
        };
      }),
    } as unknown as StudentUnitOfWork;
    const noopHandler = new UpdateStudentHandler(noopUow, { pushSnapshots });
    await noopHandler.execute(new UpdateStudentCommand({ mssv: 'DEMO001', fullName: 'Old Name' }));
    expect(pushSnapshots).toHaveBeenCalledTimes(1);
  });
});
