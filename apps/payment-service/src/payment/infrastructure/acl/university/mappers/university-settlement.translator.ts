import { createHash } from 'node:crypto';
import type { UniversitySettlementDecision } from '../../../../application/ports/university-gateway.port';

export class UniversitySettlementTranslator {
  static translate(externalOutcome: {
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  }): UniversitySettlementDecision {
    const rawEvidenceHash = createHash('sha256')
      .update(JSON.stringify(externalOutcome))
      .digest('hex');

    switch (externalOutcome.outcome) {
      case 'ACCEPTED':
        return {
          outcome: 'CONFIRMED',
          settlementId: externalOutcome.settlementId,
          code: externalOutcome.code,
          rawEvidenceHash,
        };
      case 'QUEUED':
        return {
          outcome: 'PENDING_ASYNC',
          code: externalOutcome.code,
          rawEvidenceHash,
        };
      case 'REJECTED':
      case 'CLOSED':
        return {
          outcome: 'DEFINITIVELY_DECLINED',
          code: externalOutcome.code ?? externalOutcome.outcome,
          declineReason: externalOutcome.code ?? externalOutcome.outcome,
          rawEvidenceHash,
        };
      default:
        return {
          outcome: 'DEFINITIVELY_DECLINED',
          declineReason: 'UNKNOWN_UNIVERSITY_OUTCOME',
          rawEvidenceHash,
        };
    }
  }
}
