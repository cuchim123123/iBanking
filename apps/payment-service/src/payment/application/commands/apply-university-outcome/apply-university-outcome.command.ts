import type { UniversityEvidence } from '../../../domain/university-evidence';

export type EvidenceSource =
  | { readonly kind: 'CALLBACK'; readonly eventId: string }
  | { readonly kind: 'EXPORT_RECOVERY' | 'OPERATOR_RECOVERY' }
  | { readonly kind: 'WORKER'; readonly claimToken: string; readonly version: number };

export class ApplyUniversityOutcomeCommand {
  constructor(
    readonly paymentId: string,
    readonly evidence: UniversityEvidence,
    readonly source: EvidenceSource,
  ) {}
}
