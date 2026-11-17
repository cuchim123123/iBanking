import { describe, expect, it, vi } from 'vitest';
import { StudentId } from '../../../domain/student-id';
import { MarkStudentObligationPaidCommand } from './mark-student-obligation-paid.command';
import { MarkStudentObligationPaidHandler } from './mark-student-obligation-paid.handler';

describe('MarkStudentObligationPaidHandler', () => {
  it('delegates markObligationPaid to unit of work and returns result', async () => {
    const markObligationPaid = vi.fn().mockResolvedValue({
      kind: 'updated',
      student: {
        mssv: 'DEMO001',
        fullName: 'Demo Student',
        faculty: 'Software Engineering',
        enrollmentStatus: 'ACTIVE',
        obligation: {
          obligationId: '01a1e9bb-0000-7000-0000-000000000001',
          amountVnd: '800000',
          version: '1',
          status: 'PAID',
        },
      },
    });

    const handler = new MarkStudentObligationPaidHandler({
      syncStudentSnapshot: vi.fn(),
      syncStudentSnapshots: vi.fn(),
      upsertOpenObligation: vi.fn(),
      deleteStudent: vi.fn(),
      clearAllStudents: vi.fn(),
      deleteObligation: vi.fn(),
      markObligationPaid,
    });

    const result = await handler.execute(new MarkStudentObligationPaidCommand({ mssv: 'demo001' }));

    expect(markObligationPaid).toHaveBeenCalledTimes(1);
    expect(markObligationPaid).toHaveBeenCalledWith({
      studentId: StudentId.from('DEMO001'),
    });
    expect(result.kind).toBe('updated');
  });
});
