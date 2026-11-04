export interface ObligationView {
  studentId: string;
  fullName: string;
  obligationId: string;
  version: string;
  amountVnd: string;
  status: 'OPEN' | 'PAID';
}

export type LookupResult =
  | { kind: 'found'; obligation: ObligationView }
  | { kind: 'missing'; code: 'STUDENT_NOT_FOUND' | 'OBLIGATION_NOT_FOUND' };

export interface ObligationReadPort {
  lookup(studentId: string): Promise<LookupResult>;
}

export class TuitionLookupHandler {
  constructor(private readonly obligations: ObligationReadPort) {}

  execute(studentId: string): Promise<LookupResult> {
    return this.obligations.lookup(studentId);
  }
}
