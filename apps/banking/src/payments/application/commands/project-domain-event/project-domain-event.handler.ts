import type { ConsolidatedProjectionEvent } from '@ibanking/contracts';
import type {
  PaymentProjectionStorePort,
  ProjectionApplyResult,
} from '../../ports/external/payment-projection-store.port';
import { buildProjectedTimelineStep } from './timeline-step.mapper';

/**
 * Pure application use-case projecting validated Kafka domain events idempotently
 * into Banking consolidated read views and contiguous payer watermarks.
 */
export class ProjectDomainEventHandler {
  constructor(private readonly store: PaymentProjectionStorePort) {}

  execute(event: ConsolidatedProjectionEvent): Promise<ProjectionApplyResult> {
    const timelineStep = buildProjectedTimelineStep(event);
    return this.store.applyEvent(event, timelineStep);
  }
}
