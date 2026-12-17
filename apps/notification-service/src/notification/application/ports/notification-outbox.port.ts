import type { EmailJobEvent } from '../commands/process-email-job/process-email-job.command';
import type { DeliveryKind } from '../../domain/entities/email-delivery.entity';

export interface EmailDeliveryRecordedEventInput {
  readonly kind: DeliveryKind;
  readonly paymentId: string;
  readonly payerId: string;
  readonly deliveryVersion: number;
  readonly status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';
  readonly errorReason?: string;
}

export interface NotificationOutboxPort {
  publishFailureAction(action: {
    readonly event: EmailJobEvent;
    readonly reason: string;
    readonly attempt: number;
    readonly exhausted: boolean;
    readonly sourceTopic?: string;
    readonly recordedAt: Date;
  }): Promise<void>;
  publishDeliveryRecorded(event: EmailDeliveryRecordedEventInput): Promise<void>;
}
