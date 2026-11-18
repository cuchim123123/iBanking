import type { ConsolidatedProjectionEvent } from '@ibanking/contracts';

export const PAYMENT_PROJECTION_STORE_PORT = Symbol('PAYMENT_PROJECTION_STORE_PORT');

export interface ProjectedTimelineStep {
  readonly eventId: string;
  readonly paymentId: string;
  readonly payerId: string;
  readonly stepType: string;
  readonly title: string;
  readonly detail: string;
  readonly occurredAtIso: string;
  readonly aggregateVersion: number;
}

export interface ProjectionApplyResult {
  readonly applied: boolean;
  readonly maxContiguousSeq: bigint | null;
}

export interface PaymentProjectionStorePort {
  applyEvent(
    event: ConsolidatedProjectionEvent,
    timelineStep: ProjectedTimelineStep | null,
  ): Promise<ProjectionApplyResult>;
}
