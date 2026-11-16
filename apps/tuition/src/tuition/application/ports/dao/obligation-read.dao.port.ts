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

export const OBLIGATION_READ_PORT = Symbol('OBLIGATION_READ_PORT');

export interface ObligationReadPort {
  lookupObligation(obligationId: string): Promise<LookupResult>;
  lookup(studentId: string): Promise<LookupResult>;
}
