export interface UniversitySubmission {
  readonly obligationId: string;
  readonly expectedVersion: string;
  readonly amountVnd: string;
  readonly currency: 'VND';
  readonly acceptUntil: string;
}

export interface UniversityRequest {
  readonly paymentId: string;
  readonly body: UniversitySubmission;
}

interface EvidenceIdentity {
  readonly bankId: string;
  readonly paymentId: string;
  readonly requestFingerprint: string;
  readonly recordedAt: string;
}

export type UniversityEvidence = EvidenceIdentity &
  (
    | { readonly outcome: 'ACCEPTED'; readonly settlementId: string }
    | {
        readonly outcome: 'REJECTED';
        readonly code:
          'ALREADY_PAID' | 'OBLIGATION_CHANGED' | 'OBLIGATION_NOT_FOUND' | 'INELIGIBLE';
      }
    | { readonly outcome: 'CLOSED'; readonly code: 'ACCEPTANCE_WINDOW_ELAPSED' }
  );

export function sameUniversityEvidence(previous: unknown, next: UniversityEvidence): boolean {
  if (!previous || typeof previous !== 'object') return false;
  const saved: Record<string, unknown> = { ...previous };
  return (
    saved.bankId === next.bankId &&
    saved.paymentId === next.paymentId &&
    saved.requestFingerprint === next.requestFingerprint &&
    saved.recordedAt === next.recordedAt &&
    saved.outcome === next.outcome &&
    (next.outcome === 'ACCEPTED'
      ? saved.settlementId === next.settlementId
      : saved.code === next.code)
  );
}
