import type { OperationStatus } from '@ibanking/contracts/settlement';
import type { TuitionResult } from '../../../../tuition-lookup/application/ports/tuition-read.port';
import type { Dispatch } from '../transactions/payment-settlement.unit-of-work.port';

export const UNIVERSITY_SETTLEMENT_PORT = Symbol('UNIVERSITY_SETTLEMENT_PORT');

export interface UniversitySettlementPort {
  lookupObligation(obligationId: string): Promise<TuitionResult>;
  resolve(dispatch: Dispatch): Promise<{ result: OperationStatus | null; retryAfterMs?: number }>;
}
