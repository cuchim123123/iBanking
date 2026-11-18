import * as fs from 'node:fs';
import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { loadConfig } from '@ibanking/runtime';
import { ReconciliationModule } from './reconciliation/reconciliation.module';

export async function bootstrapReconciliationService() {
  const logger = new Logger('ReconciliationService');
  const config = loadConfig('reconciliation');

  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DATABASE_POOL_MAX,
    idleTimeoutMillis: config.DATABASE_POOL_IDLE_TIMEOUT_MS,
  });

  // Run SQL migration if exists
  const migrationCandidates = [
    path.resolve(__dirname, '../migrations/0001_init_reconciliation.sql'),
    path.resolve(
      process.cwd(),
      'apps/reconciliation-service/migrations/0001_init_reconciliation.sql',
    ),
    path.resolve(
      __dirname,
      '../../../../apps/reconciliation-service/migrations/0001_init_reconciliation.sql',
    ),
  ];
  const migrationPath = migrationCandidates.find(fs.existsSync);
  if (migrationPath) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
    logger.log(`Executed migration from ${migrationPath}`);
  } else {
    logger.warn('Warning: 0001_init_reconciliation.sql migration file not found!');
  }

  const app = await NestFactory.create(ReconciliationModule.register({ pool, config }), {
    logger: ['error', 'warn', 'log'],
  });

  app.enableShutdownHooks();

  await app.listen(config.HTTP_PORT);
  logger.log(`[ReconciliationService] HTTP listening on port ${config.HTTP_PORT}`);

  const shutdown = async () => {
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
