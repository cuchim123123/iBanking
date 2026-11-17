import { describe, expect, it, vi } from 'vitest';
import type { StudentUnitOfWork } from '../../ports/transactions/student.unit-of-work.port';
import { CreateStudentCommand } from './create-student.command';
import { CreateStudentHandler } from './create-student.handler';

describe('CreateStudentHandler', () => {
  it('delegates normalized Student aggregate creation to the unit of work', async () => {
    const createStudent = vi.fn().mockResolvedValue({
      kind: 'created',
      profile: {
        mssv: '522H0099',
        fullName: 'Le Minh',
        faculty: 'Data Science',
        enrollmentStatus: 'ACTIVE',
        studentVersion: 1,
        updatedAt: '2026-11-16T01:00:00.000000Z',
      },
    });
    const pushSnapshots = vi.fn().mockResolvedValue(undefined);
    const uow = { createStudent } as unknown as StudentUnitOfWork;
    const handler = new CreateStudentHandler(uow, { pushSnapshots });

    const result = await handler.execute(
      new CreateStudentCommand({
        mssv: ' 522h0099 ',
        fullName: '  Le Minh  ',
        faculty: ' Data Science ',
        enrollmentStatus: 'ACTIVE',
      }),
    );

    expect(createStudent).toHaveBeenCalledTimes(1);
    const createdAggregate = createStudent.mock.calls[0]?.[0];
    expect(createdAggregate.mssv).toBe('522H0099');
    expect(createdAggregate.fullName).toBe('Le Minh');
    expect(pushSnapshots).toHaveBeenCalledWith([
      expect.objectContaining({ mssv: '522H0099', studentVersion: 1 }),
    ]);
    expect(result).toMatchObject({ kind: 'created', student: { mssv: '522H0099' } });
  });

  it('returns student_exists and skips push when MSSV is already registered', async () => {
    const pushSnapshots = vi.fn();
    const uow = {
      createStudent: vi.fn().mockResolvedValue({ kind: 'already_exists' }),
    } as unknown as StudentUnitOfWork;
    const handler = new CreateStudentHandler(uow, { pushSnapshots });

    const result = await handler.execute(
      new CreateStudentCommand({ mssv: 'DEMO001', fullName: 'Demo Student' }),
    );
    expect(result).toEqual({ kind: 'student_exists' });
    expect(pushSnapshots).not.toHaveBeenCalled();
  });
});
