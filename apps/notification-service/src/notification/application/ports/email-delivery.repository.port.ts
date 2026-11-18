import type { EmailDelivery } from '../../domain/entities/email-delivery.entity';

export const EMAIL_DELIVERY_REPOSITORY_PORT = Symbol('EMAIL_DELIVERY_REPOSITORY_PORT');

export interface EmailDeliveryRepositoryPort {
  findByDedupeKey(dedupeKey: string): Promise<EmailDelivery | null>;
  save(delivery: EmailDelivery): Promise<void>;
}
