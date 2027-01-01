import { ProcessVerificationEventCommand } from '../../application/commands/process-verification-event/process-verification-event.command';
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
    const outcome =
      event.eventType === 'banking.verification.otp-verified.v1'
        ? 'VERIFIED'
        : event.payload.reason === 'OTP_EXPIRED'
          ? 'LEGACY_EXPIRY'
          : 'LOCKED';
    const decision = await this.processVerificationEventHandler.execute(
      new ProcessVerificationEventCommand(
        event.eventId,
        event.eventType,
        event.payload.paymentId.toLowerCase(),
        event.payload.payerId,
        outcome,
      ),
    );
    if (decision === 'NOT_FOUND' || decision === 'WRONG_PAYER')
      this.logger.warn(
        `Ignored verification event ${event.eventId} for payment ${event.payload.paymentId} (${decision})`,
      );
    return true;
  }
}
