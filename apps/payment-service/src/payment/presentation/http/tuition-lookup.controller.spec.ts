import { describe, expect, it, vi } from 'vitest';
import { LookupStudentTuitionHandler } from '../../application/queries/lookup-student-tuition/lookup-student-tuition.handler';
import { TuitionLookupController } from './tuition-lookup.controller';
import type {
  PaymentRepositoryPort,
  UniversityClientPort,
} from '../../application/ports/payment.ports';

describe('TuitionLookupController', () => {
  it('returns tuition details enriched with payer paymentStatus when found', async () => {
    const mockUnivClient: Partial<UniversityClientPort> = {
      lookupStudentTuition: vi.fn().mockResolvedValue({
        kind: 'found',
        tuition: {
          studentId: '20240001',
          fullName: 'Nguyen Van A',
          obligationId: '11111111-1111-4111-8111-111111111111',
          amountVnd: '5000000',
          status: 'PAID',
        },
      }),
    };
    const mockPaymentRepo: Partial<PaymentRepositoryPort> = {
      findLatestStatusForObligation: vi.fn().mockResolvedValue('PROCESSING'),
    };

    const controller = new TuitionLookupController(
      new LookupStudentTuitionHandler(
        mockUnivClient as UniversityClientPort,
        mockPaymentRepo as PaymentRepositoryPort,
      ),
    );
    const result = await controller.lookup('20240001', 'payer-1');

    expect(result).toEqual({
      studentId: '20240001',
      fullName: 'Nguyen Van A',
      obligationId: '11111111-1111-4111-8111-111111111111',
      amountVnd: '5000000',
      status: 'PAID',
      paymentStatus: 'PROCESSING',
    });
    expect(mockPaymentRepo.findLatestStatusForObligation).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      'payer-1',
    );
  });

  it('throws 404 when student is missing', async () => {
    const mockUnivClient: Partial<UniversityClientPort> = {
      lookupStudentTuition: vi.fn().mockResolvedValue({
        kind: 'missing',
        code: 'STUDENT_NOT_FOUND',
      }),
    };

    const controller = new TuitionLookupController(
      new LookupStudentTuitionHandler(mockUnivClient as UniversityClientPort),
    );
    await expect(controller.lookup('20240099')).rejects.toThrow();
  });
});
