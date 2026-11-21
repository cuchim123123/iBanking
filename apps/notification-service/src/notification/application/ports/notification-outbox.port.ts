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
  publishDeliveryRecorded(event: EmailDeliveryRecordedEventInput): Promise<void>;
}
