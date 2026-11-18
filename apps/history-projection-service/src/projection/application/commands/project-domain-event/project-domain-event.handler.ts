import { Inject, Injectable } from '@nestjs/common';
import type { ConsolidatedProjectionEvent } from '@ibanking/contracts';
import {
  PAYMENT_PROJECTION_STORE_PORT,
  type PaymentProjectionStorePort,
  type ProjectionApplyResult,
} from '../../ports/payment-projection-store.port';
import { buildProjectedTimelineStep } from './timeline-step.mapper';

/**
 * Application use-case projecting validated Kafka domain events idempotently
 * into Banking consolidated read views and contiguous payer watermarks.
 */
@Injectable()
export class ProjectDomainEventHandler {
  constructor(
    @Inject(PAYMENT_PROJECTION_STORE_PORT)
    private readonly store: PaymentProjectionStorePort,
  ) {}

  execute(event: ConsolidatedProjectionEvent): Promise<ProjectionApplyResult> {
    const timelineStep = buildProjectedTimelineStep(event);
    return this.store.applyEvent(event, timelineStep);
  }
}
