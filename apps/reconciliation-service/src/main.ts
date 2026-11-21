import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import {
  ApiErrorFilter,
  configureHttpServerTimeouts,
  createPgPool,
  loadConfig,
  resolveMigrationDirectory,
  runSqlMigrations,
} from '@ibanking/runtime';
import { ReconciliationModule } from './reconciliation/reconciliation.module';

export async function bootstrapReconciliationService() {
  const logger = new Logger('ReconciliationService');
  const config = loadConfig('reconciliation');

  const pool = createPgPool({
    connectionString: config.DATABASE_URL,
    timeoutMs: config.DATABASE_TIMEOUT_MS,
    poolMax: config.DATABASE_POOL_MAX,
    idleTimeoutMillis: config.DATABASE_POOL_IDLE_TIMEOUT_MS,
    logger,
    label: 'ReconciliationService',
  });

  const migrationDir = resolveMigrationDirectory(
    [
      path.resolve(__dirname, '../migrations'),
      path.resolve(process.cwd(), 'apps/reconciliation-service/migrations'),
      path.resolve(__dirname, '../../../../apps/reconciliation-service/migrations'),
    ],
    'ReconciliationService',
  );
  await runSqlMigrations(pool, migrationDir);
  logger.log(`Applied SQL migrations from ${migrationDir}`);

  const app = await NestFactory.create(ReconciliationModule.register({ pool, config }), {
    logger: ['error', 'warn', 'log'],
  });
  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();

  const httpServer = await app.listen(config.HTTP_PORT);
  configureHttpServerTimeouts(httpServer);
  logger.log(`[ReconciliationService] HTTP listening on port ${config.HTTP_PORT}`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log('Shutting down ReconciliationService gracefully...');
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return app;
}

if (require.main === module) {
  bootstrapReconciliationService().catch((err) => {
    console.error('Fatal reconciliation-service startup error:', err);
    process.exit(1);
  });
}
