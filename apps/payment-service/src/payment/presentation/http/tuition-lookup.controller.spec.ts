import { describe, expect, it, vi } from 'vitest';
import { TuitionLookupController } from './tuition-lookup.controller';
import type { UniversityClientPort } from '../../application/ports/payment.ports';

describe('TuitionLookupController', () => {
  it('returns tuition details when found', async () => {
    const mockUnivClient: Partial<UniversityClientPort> = {
      lookupStudentTuition: vi.fn().mockResolvedValue({
        kind: 'found',
        tuition: {
          studentId: '20240001',
          fullName: 'Nguyen Van A',
          amountVnd: '5000000',
        },
      }),
    };

    const controller = new TuitionLookupController(mockUnivClient as UniversityClientPort);
    const result = await controller.lookup('20240001');

    expect(result).toEqual({
      studentId: '20240001',
      fullName: 'Nguyen Van A',
      amountVnd: '5000000',
    });
  });

  it('throws 404 when student is missing', async () => {
    const mockUnivClient: Partial<UniversityClientPort> = {
      lookupStudentTuition: vi.fn().mockResolvedValue({
        kind: 'missing',
        code: 'STUDENT_NOT_FOUND',
      }),
    };

    const controller = new TuitionLookupController(mockUnivClient as UniversityClientPort);
    await expect(controller.lookup('20240099')).rejects.toThrow();
  });
});
