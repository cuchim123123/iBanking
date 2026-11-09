export interface UniversityObligation {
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

export const TUITION_READ_PORT = Symbol('TUITION_READ_PORT');

export interface TuitionReadPort {
  lookup(studentId: string): Promise<TuitionResult>;
  lookupObligation(obligationId: string): Promise<TuitionResult>;
}
