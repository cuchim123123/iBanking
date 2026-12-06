import type { UniversityEvidence } from '../../../domain/university-evidence';

export type EvidenceSource =
  | { readonly kind: 'CALLBACK'; readonly eventId: string }
  | { readonly kind: 'WORKER'; readonly claimToken: string | null };

export class ApplyUniversityOutcomeCommand {
  constructor(
    readonly paymentId: string,
    readonly evidence: UniversityEvidence,
    readonly source: EvidenceSource,
  ) {}
}
