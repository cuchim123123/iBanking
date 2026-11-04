import type { LookupResult, ObligationReadPort } from '../ports/obligation-read.port';

export class TuitionLookupHandler {
  constructor(private readonly obligations: ObligationReadPort) {}

  byObligation(obligationId: string): Promise<LookupResult> {
    return this.obligations.lookupObligation(obligationId);
  }

  execute(studentId: string): Promise<LookupResult> {
    return this.obligations.lookup(studentId);
  }
}
