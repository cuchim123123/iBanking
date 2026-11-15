import { describe, expect, it } from 'vitest';
import { TuitionQueryHandler } from './tuition-query.handler';

describe('TuitionQueryHandler', () => {
  it('maps OPEN obligations to UNPAID and PAID obligations to PAID while propagating missing/unavailable', async () => {
    const handler = new TuitionQueryHandler({
      lookupObligation: async () => ({ kind: 'unavailable' }),
      lookup: async (studentId) => {
        if (studentId === 'DEMO001') {
          return {
            kind: 'found',
            obligation: {
              obligationId: '11111111-1111-4111-8111-111111111111',
              studentId: 'DEMO001',
              fullName: 'Nguyen Van A',
              amountVnd: '5000000',
              version: 'v1',
              status: 'OPEN',
            },
          };
        }
        if (studentId === 'PAID001') {
          return {
            kind: 'found',
            obligation: {
              obligationId: '22222222-2222-4222-8222-222222222222',
              studentId: 'PAID001',
              fullName: 'Tran Thi B',
              amountVnd: '3000000',
              version: 'v2',
              status: 'PAID',
            },
          };
        }
        return { kind: 'missing', code: 'STUDENT_NOT_FOUND' as const };
      },
    });

    await expect(handler.execute(' demo001 ')).resolves.toEqual({
      kind: 'found',
      tuition: {
        student: { studentId: 'DEMO001', fullName: 'Nguyen Van A' },
        invoice: {
          invoiceId: '11111111-1111-4111-8111-111111111111',
          amountVnd: '5000000',
          status: 'UNPAID',
        },
      },
    });
    await expect(handler.execute('PAID001')).resolves.toEqual({
      kind: 'found',
      tuition: {
        student: { studentId: 'PAID001', fullName: 'Tran Thi B' },
        invoice: {
          invoiceId: '22222222-2222-4222-8222-222222222222',
          amountVnd: '3000000',
          status: 'PAID',
        },
      },
    });
    await expect(handler.execute('NONE001')).resolves.toEqual({
      kind: 'missing',
      code: 'STUDENT_NOT_FOUND',
    });
  });
});
