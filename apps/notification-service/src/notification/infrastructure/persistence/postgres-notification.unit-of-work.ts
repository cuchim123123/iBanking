import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
import type {
  NotificationUnitOfWorkPort,
  NotificationUnitOfWorkRepositories,
} from '../../application/ports/notification-unit-of-work.port';
import { PostgresConsumerInboxRepository } from './postgres-consumer-inbox.repository';
import { PostgresEmailDeliveryRepository } from './postgres-email-delivery.repository';
import { PostgresNotificationOutboxRepository } from './postgres-notification-outbox.repository';

@Injectable()
export class PostgresNotificationUnitOfWork implements NotificationUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async executeInTransaction<T>(
    work: (repos: NotificationUnitOfWorkRepositories) => Promise<T>,
  ): Promise<T> {
    return runPoolTransaction(this.pool, async (client) => {
      const deliveries = new PostgresEmailDeliveryRepository(client);
      const inbox = new PostgresConsumerInboxRepository(client);
      const outbox = new PostgresNotificationOutboxRepository(client);
      return work({ deliveries, inbox, outbox });
    });
  }
}
