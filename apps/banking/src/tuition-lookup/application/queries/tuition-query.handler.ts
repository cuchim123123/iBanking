import type { TuitionReadPort } from '../ports/tuition-read.port';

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
