import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime/postgres';
import type { NotificationConfig } from '@ibanking/runtime/config';
import type {
  NotificationUnitOfWorkPort,
  NotificationUnitOfWorkRepositories,
} from '../../application/ports/notification-unit-of-work.port';
import { PostgresEmailDeliveryRepository } from './postgres-email-delivery.repository';
import { PostgresNotificationOutboxRepository } from './postgres-notification-outbox.repository';

@Injectable()
export class PostgresNotificationUnitOfWork implements NotificationUnitOfWorkPort {
  constructor(
    private readonly pool: Pool,
    private readonly retryDelays: Pick<
      NotificationConfig,
      'EMAIL_RETRY_15S_MS' | 'EMAIL_RETRY_60S_MS'
    >,
  ) {}

  async executeInTransaction<T>(
    work: (repos: NotificationUnitOfWorkRepositories) => Promise<T>,
  ): Promise<T> {
    return runPoolTransaction(this.pool, async (client) => {
      const deliveries = new PostgresEmailDeliveryRepository(client);
      const outbox = new PostgresNotificationOutboxRepository(client, this.retryDelays);
      return work({
        deliveries,
        outbox,
        now: async () =>
          (await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now,
      });
    });
  }
}
