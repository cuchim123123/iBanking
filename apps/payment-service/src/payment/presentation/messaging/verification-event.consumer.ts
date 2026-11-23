import { Injectable, Logger } from '@nestjs/common';
import type { VerificationEventEnvelope } from '@ibanking/contracts';
import { ProcessVerificationEventHandler } from '../../application/commands/process-verification-event/process-verification-event.handler';

/**
 * Thin Kafka inbound adapter for verification events.
 * Delegates inbox deduplication and race-safe OTP payment state convergence to ProcessVerificationEventHandler.
 */
@Injectable()
export class VerificationEventConsumer {
  private readonly logger = new Logger(VerificationEventConsumer.name);

  constructor(private readonly processVerificationEventHandler: ProcessVerificationEventHandler) {}

  async handleEvent(event: VerificationEventEnvelope): Promise<boolean> {
    this.logger.debug(
      `Dispatching verification event ${event.eventId} (${event.eventType}) for payment ${event.payload.paymentId}`,
    );
    return this.processVerificationEventHandler.execute(event);
  }
}
