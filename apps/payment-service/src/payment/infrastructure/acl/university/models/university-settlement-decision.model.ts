export type SettlementOutcome = 'CONFIRMED' | 'PENDING_ASYNC' | 'DEFINITIVELY_DECLINED';

export interface UniversitySettlementDecision {
  outcome: SettlementOutcome;
  code?: string;
  settlementId?: string;
  declineReason?: string;
  rawEvidenceHash?: string;
}
