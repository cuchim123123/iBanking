import { describe, expect, it, vi } from 'vitest';
import { TuitionObligation } from '../../../domain/tuition-obligation';
import { MarkStudentObligationPaidCommand } from './mark-student-obligation-paid.command';
import { MarkStudentObligationPaidHandler } from './mark-student-obligation-paid.handler';

const obligationId = '01a1e9bb-0000-7000-0000-000000000001';
const expected = { obligationId, version: '1' };

describe('MarkStudentObligationPaidHandler', () => {
  it('denies manual PAID before opening a transaction by default', async () => {
    const inObligationTransaction = vi.fn();
    const handler = new MarkStudentObligationPaidHandler({
      inObligationTransaction,
    });
    await expect(
      handler.execute(new MarkStudentObligationPaidCommand({ mssv: 'DEMO001', expected })),
    ).resolves.toEqual({ kind: 'fixture_only' });
    expect(inObligationTransaction).not.toHaveBeenCalled();
  });

  it('reconstitutes locked TuitionObligation, invokes obligation.markPaid() in application UoW, and persists update', async () => {
    const obligation = TuitionObligation.create({
      id: '01a1e9bb-0000-7000-0000-000000000001',
      studentId: 'DEMO001',
      amount: '800000',
      version: '1',
      status: 'OPEN',
    });
    const updateObligation = vi.fn().mockResolvedValue(undefined);

    const handler = new MarkStudentObligationPaidHandler(
      {
        inObligationTransaction: vi.fn(async (work) =>
          work({
            lockStudentSnapshot: async () => ({
              mssv: 'DEMO001',
              fullName: 'Demo Student',
              faculty: 'Software Engineering',
              enrollmentStatus: 'ACTIVE',
            }),
            lockObligation: async () => ({ obligation, tuitionVersion: 1n }),
            insertObligation: vi.fn(),
            updateObligation,
            deleteObligation: vi.fn(),
          }),
        ),
      },
      true,
    );

    const result = await handler.execute(
      new MarkStudentObligationPaidCommand({ mssv: 'demo001', expected }),
    );

    expect(updateObligation).toHaveBeenCalledWith(obligation, 2n);
    expect(obligation.status).toBe('PAID');
    expect(result).toEqual({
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
  });

  it('returns already_paid without updating DB when obligation is already PAID', async () => {
    const obligation = TuitionObligation.reconstitute({
      id: '01a1e9bb-0000-7000-0000-000000000001',
      studentId: 'DEMO001',
      amount: '800000',
      version: '1',
      status: 'PAID',
    });
    const updateObligation = vi.fn();

    const handler = new MarkStudentObligationPaidHandler(
      {
        inObligationTransaction: vi.fn(async (work) =>
          work({
            lockStudentSnapshot: async () => ({
              mssv: 'DEMO001',
              fullName: 'Demo Student',
              faculty: 'Software Engineering',
              enrollmentStatus: 'ACTIVE',
            }),
            lockObligation: async () => ({ obligation, tuitionVersion: 2n }),
            insertObligation: vi.fn(),
            updateObligation,
            deleteObligation: vi.fn(),
          }),
        ),
      },
      true,
    );

    const result = await handler.execute(
      new MarkStudentObligationPaidCommand({ mssv: 'DEMO001', expected }),
    );

    expect(result.kind).toBe('already_paid');
    expect(updateObligation).not.toHaveBeenCalled();
  });
});
