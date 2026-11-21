import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  createKafkaClient,
  createPgPool,
  loadConfig,
  parseKafkaBrokers,
  resolveMigrationDirectory,
  runSqlMigrations,
  startHealthServer,
  TransactionalOutboxRelay,
  type KafkaProducer,
} from '@ibanking/runtime';
import { NotificationKafkaRunner } from './notification/infrastructure/messaging/notification-kafka.runner';
import { NotificationModule } from './notification/notification.module';

export async function bootstrapNotificationService() {
  const logger = new Logger('NotificationService');
  const config = loadConfig('notification');
  const pool = createPgPool({
    connectionString: config.DATABASE_URL,
    timeoutMs: config.DATABASE_TIMEOUT_MS,
    poolMax: config.DATABASE_POOL_MAX,
    idleTimeoutMillis: config.DATABASE_POOL_IDLE_TIMEOUT_MS,
    logger,
    label: 'NotificationService',
  });

  const migrationDir = resolveMigrationDirectory(
    [
      path.resolve(__dirname, 'notification/infrastructure/persistence/migrations'),
      path.resolve(
        process.cwd(),
        'apps/notification-service/src/notification/infrastructure/persistence/migrations',
      ),
      path.resolve(
        __dirname,
        '../../../../apps/notification-service/src/notification/infrastructure/persistence/migrations',
      ),
    ],
    'NotificationService',
  );
  await runSqlMigrations(pool, migrationDir);
  logger.log(`Applied SQL migrations from ${migrationDir}`);

  const app = await NestFactory.createApplicationContext(
    NotificationModule.register({ pool, config }),
    { logger: ['error', 'warn', 'log'] },
  );
  await app.init();

  const runner = app.get(NotificationKafkaRunner);
  logger.log('Kafka notification worker started.');

  let outboxRelay: TransactionalOutboxRelay | null = null;
  let producer: KafkaProducer | null = null;
  if (config.KAFKA_BROKERS) {
    const brokers = parseKafkaBrokers(config.KAFKA_BROKERS);
    if (brokers.length > 0) {
      const kafka = createKafkaClient({
        clientId: `${config.KAFKA_CLIENT_ID}-outbox`,
        brokers,
      });
      producer = kafka.producer({
        kafkaJS: {
          idempotent: true,
          allowAutoTopicCreation: false,
        },
      });
      await producer.connect();
      outboxRelay = new TransactionalOutboxRelay({
        pool,
        producer,
        tableName: 'notification_outbox_events',
        pollIntervalMs: 250,
      });
      await outboxRelay.start();
      logger.log('Notification transactional outbox relay started.');
    }
  }

  const healthServer = await startHealthServer({
    port: config.HTTP_PORT,
    serviceName: 'notification-service',
    checkReady: async () => {
      await pool.query('SELECT 1');
    },
  });
  logger.log(`Health HTTP server listening on port ${healthServer.boundPort}`);

  let stopped = false;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    logger.log('Shutting down gracefully...');
    if (outboxRelay) {
      await outboxRelay.stop();
    }
    if (producer) {
      await producer.disconnect().catch(() => {});
    }
    await healthServer.stop();
    await runner.onApplicationShutdown();
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { app, pool, runner };
}

if (require.main === module) {
  bootstrapNotificationService().catch((err) => {
    console.error('[NotificationService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
