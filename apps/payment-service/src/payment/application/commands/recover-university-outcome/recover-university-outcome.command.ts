import type { UniversityEvidence } from '../../../domain/university-evidence';

export class RecoverUniversityOutcomeCommand {
  constructor(
    readonly paymentId: string,
    readonly source:
      | { readonly kind: 'EXPORT'; readonly evidence: UniversityEvidence }
      | { readonly kind: 'OPERATOR' },
  ) {}
}

export type UniversityRecoveryResult = 'APPLIED' | 'REPLAY' | 'CONFLICT' | 'NOT_TERMINAL' | 'BUSY';
