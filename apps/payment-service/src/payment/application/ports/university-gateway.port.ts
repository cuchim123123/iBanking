import type { Submission } from '@ibanking/contracts/settlement';
import type { PayableTuition } from '../../domain';

export type SettlementOutcome = 'CONFIRMED' | 'PENDING_ASYNC' | 'DEFINITIVELY_DECLINED';

export interface UniversitySettlementDecision {
  outcome: SettlementOutcome;
  code?: string;
  settlementId?: string;
  declineReason?: string;
  rawEvidenceHash?: string;
}

export const UNIVERSITY_GATEWAY_PORT = Symbol('UNIVERSITY_GATEWAY_PORT');

export interface UniversityGatewayPort {
  lookupObligation(
    obligationId: string,
  ): Promise<
    { kind: 'found'; obligation: PayableTuition } | { kind: 'missing' } | { kind: 'unavailable' }
  >;

  submitTuitionSettlement(input: {
    paymentId: string;
    obligationId: string;
    obligationVersion: string;
    amountVnd: bigint;
    acceptUntil: Date;
    requestEnvelope?: Submission;
  }): Promise<UniversitySettlementDecision>;

  inquireTuitionSettlement(paymentId: string): Promise<UniversitySettlementDecision | null>;

  closeTuitionSettlement(input: {
    paymentId: string;
    obligationId: string;
    obligationVersion: string;
    amountVnd: bigint;
    acceptUntil: Date;
    requestEnvelope?: Submission;
  }): Promise<UniversitySettlementDecision>;
}
