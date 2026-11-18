import * as fs from 'node:fs';
import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { loadConfig } from '@ibanking/runtime';
import { NotificationKafkaRunner } from './notification/infrastructure/messaging/notification-kafka.runner';
import { NotificationModule } from './notification/notification.module';

export async function bootstrapNotificationService() {
  const config = loadConfig('notification');
  const pool = new Pool({ connectionString: config.DATABASE_URL });

  // Run SQL schema migration if present
  const migrationCandidates = [
    path.resolve(
      __dirname,
      'notification/infrastructure/persistence/migrations/0001_init_notification.sql',
    ),
    path.resolve(
      process.cwd(),
      'apps/notification-service/src/notification/infrastructure/persistence/migrations/0001_init_notification.sql',
    ),
    path.resolve(
      __dirname,
      '../../../../apps/notification-service/src/notification/infrastructure/persistence/migrations/0001_init_notification.sql',
    ),
  ];
  const migrationPath = migrationCandidates.find(fs.existsSync);
  if (migrationPath) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
    console.log(`[NotificationService] Executed migration from ${migrationPath}`);
  } else {
    console.warn(
      '[NotificationService] Warning: 0001_init_notification.sql migration file not found!',
    );
  }

  const app = await NestFactory.createApplicationContext(
    NotificationModule.register({ pool, config }),
    { logger: ['error', 'warn', 'log'] },
  );

  const runner = app.get(NotificationKafkaRunner);
  await runner.onApplicationBootstrap();
  console.log('[NotificationService] Kafka notification worker started.');

  const shutdown = async () => {
    console.log('[NotificationService] Shutting down gracefully...');
    await runner.onApplicationShutdown();
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { app, pool, runner };
}

if (require.main === module) {
  bootstrapNotificationService().catch((err) => {
    console.error('[NotificationService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
