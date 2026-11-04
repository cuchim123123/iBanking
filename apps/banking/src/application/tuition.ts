interface UniversityObligation {
  studentId: string;
  fullName: string;
  obligationId: string;
  amountVnd: string;
  version: string;
  status: 'OPEN' | 'PAID';
}

export type TuitionResult =
  | { kind: 'found'; obligation: UniversityObligation }
  | { kind: 'missing'; code: 'STUDENT_NOT_FOUND' | 'OBLIGATION_NOT_FOUND' }
  | { kind: 'unavailable' };

export interface TuitionReadPort {
  lookup(studentId: string): Promise<TuitionResult>;
}

export class TuitionQueryHandler {
  constructor(private readonly university: TuitionReadPort) {}

  async execute(studentId: string) {
    const result = await this.university.lookup(studentId);
    if (result.kind !== 'found') return result;
    const { obligation } = result;
    return {
      kind: 'found' as const,
      tuition: {
        student: { studentId: obligation.studentId, fullName: obligation.fullName },
        invoice: {
          invoiceId: obligation.obligationId,
          amountVnd: obligation.amountVnd,
          status: obligation.status === 'OPEN' ? 'UNPAID' : 'PAID',
        },
      },
    };
  }
}
