import type { PayableTuition } from '../../../../domain';
import type { UniversitySettlementDecision } from '../models/university-settlement-decision.model';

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
  }): Promise<UniversitySettlementDecision>;

  inquireTuitionSettlement(paymentId: string): Promise<UniversitySettlementDecision | null>;

  closeTuitionSettlement(input: {
    paymentId: string;
    obligationId: string;
    obligationVersion: string;
    amountVnd: bigint;
    acceptUntil: Date;
  }): Promise<UniversitySettlementDecision>;
}
