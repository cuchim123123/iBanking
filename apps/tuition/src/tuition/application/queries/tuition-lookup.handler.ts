import { StudentId } from '../../domain/student-id';
import type { LookupResult, ObligationReadPort } from '../ports/dao/obligation-read.dao.port';

export class TuitionLookupHandler {
  constructor(private readonly obligations: ObligationReadPort) {}

  execute(studentId: string): Promise<LookupResult> {
    const normalizedId = StudentId.from(studentId).value;
    return this.obligations.lookup(normalizedId);
  }
}
