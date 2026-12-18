import type { ObligationReadPort } from '../ports/dao/obligation-read.dao.port';

export class LookupObligationHandler {
  constructor(private readonly obligations: ObligationReadPort) {}

  execute(obligationId: string) {
    return this.obligations.lookupObligation(obligationId);
  }
}
