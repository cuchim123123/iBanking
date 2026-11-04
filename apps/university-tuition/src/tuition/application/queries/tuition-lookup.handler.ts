import type { LookupResult, ObligationReadPort } from '../ports/obligation-read.port';

export class TuitionLookupHandler {
  constructor(private readonly obligations: ObligationReadPort) {}

  execute(studentId: string): Promise<LookupResult> {
    return this.obligations.lookup(studentId);
  }
}
