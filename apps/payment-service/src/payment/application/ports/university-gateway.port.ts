import type { UniversityEvidence, UniversityRequest } from '../../domain/university-evidence';

export type UniversityObservation =
  UniversityEvidence | { readonly outcome: 'QUEUED' } | { readonly outcome: 'UNRESOLVED' };

export const UNIVERSITY_GATEWAY_PORT = Symbol('UNIVERSITY_GATEWAY_PORT');

export interface UniversityGatewayPort {
  submitPayment(request: UniversityRequest): Promise<UniversityObservation>;
  inquirePayment(paymentId: string): Promise<UniversityObservation | null>;
  closePayment(request: UniversityRequest): Promise<UniversityObservation>;
}
