import { StudentLookupId, TuitionObligationSummary } from '../../domain/tuition-obligation-summary';
import type { TuitionReadPort } from '../ports/tuition-read.port';

export class TuitionQueryHandler {
  constructor(private readonly university: TuitionReadPort) {}

  async execute(studentId: string) {
    const normalizedId = StudentLookupId.from(studentId);
    const result = await this.university.lookup(normalizedId.value);
    if (result.kind !== 'found') return result;
    return {
      kind: 'found' as const,
      tuition: TuitionObligationSummary.reconstitute(result.obligation).toView(),
    };
  }
}
