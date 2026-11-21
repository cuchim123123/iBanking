import type { ConsumerInboxPort } from './consumer-inbox.port';
import type { EmailDeliveryRepositoryPort } from './email-delivery.repository.port';
import type { NotificationOutboxPort } from './notification-outbox.port';

export const NOTIFICATION_UOW_PORT = Symbol('NOTIFICATION_UOW_PORT');

export interface NotificationUnitOfWorkRepositories {
  readonly deliveries: EmailDeliveryRepositoryPort;
  readonly inbox: ConsumerInboxPort;
  readonly outbox?: NotificationOutboxPort;
}

export interface NotificationUnitOfWorkPort {
  executeInTransaction<T>(
    work: (repos: NotificationUnitOfWorkRepositories) => Promise<T>,
  ): Promise<T>;
}
