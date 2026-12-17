import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as grpc from '@grpc/grpc-js';
import type {
  GetJournalRequest,
  GetJournalResponse,
  PostCaptureJournalRequest,
  PostCaptureJournalResponse,
} from '@ibanking/contracts';
import {
  createPgPool,
  loadConfig,
  loadGrpcClientConstructor,
  resolveContractProtoPath,
  resolveMigrationDirectory,
  runSqlMigrations,
  startGrpcServer,
  startHealthServer,
  wrapGrpcServiceHandlers,
} from '@ibanking/runtime';
import { LedgerModule } from './ledger/ledger.module';
import { LedgerGrpcController } from './ledger/presentation/grpc/ledger-grpc.controller';
import { LedgerCommandConsumer } from './ledger/infrastructure/messaging/ledger-command.consumer';
import { LedgerKafkaRunner } from './ledger/infrastructure/messaging/ledger-kafka.runner';

export async function bootstrapLedgerService() {
  const logger = new Logger('LedgerService');
  const env = loadConfig('ledger');
  const pool = createPgPool({
    connectionString: env.DATABASE_URL,
    timeoutMs: env.DATABASE_TIMEOUT_MS,
    poolMax: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: env.DATABASE_POOL_IDLE_TIMEOUT_MS,
    logger,
    label: 'LedgerService',
  });

  const migrationDir = resolveMigrationDirectory(
    [
      path.resolve(__dirname, 'ledger/infrastructure/persistence/migrations'),
      path.resolve(
        process.cwd(),
        'apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
      ),
      path.resolve(
        __dirname,
        '../../../../apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
      ),
    ],
    'LedgerService',
  );
  await runSqlMigrations(pool, migrationDir);
  logger.log(`Applied SQL migrations from ${migrationDir}`);

  const app = await NestFactory.createApplicationContext(
    LedgerModule.register({ pool, config: env }),
    { logger: ['error', 'warn', 'log'] },
  );
  await app.init();

  const controller = app.get(LedgerGrpcController);
  const commandConsumer = app.get(LedgerCommandConsumer);

  const protoPath = resolveContractProtoPath('ibanking/ledger/v1/ledger_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.ledger.v1',
    serviceName: 'LedgerService',
  });

  const server = new grpc.Server();
  server.addService(
    ServiceConstructor.service,
    wrapGrpcServiceHandlers(
      {
        PostCaptureJournal: (
          call: grpc.ServerUnaryCall<PostCaptureJournalRequest, PostCaptureJournalResponse>,
          callback: grpc.sendUnaryData<PostCaptureJournalResponse>,
        ) => controller.postCaptureJournal(call, callback),
        GetJournal: (
          call: grpc.ServerUnaryCall<GetJournalRequest, GetJournalResponse>,
          callback: grpc.sendUnaryData<GetJournalResponse>,
        ) => controller.getJournal(call, callback),
      },
      {
        expectedToken: env.INTERNAL_GRPC_TOKEN,
        allowedCallers: {
          PostCaptureJournal: ['payment-service'],
          GetJournal: ['payment-service', 'reconciliation-service', 'history-projection-service'],
        },
      },
    ),
  );

  const { boundPort, stop: stopGrpc } = await startGrpcServer(server, env.GRPC_PORT, env.GRPC_HOST);
  logger.log(`gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

  const healthServer = await startHealthServer({
    host: env.GRPC_HOST,
    port: env.HTTP_PORT,
    serviceName: 'ledger-service',
    checkReady: async () => {
      await pool.query('SELECT 1');
    },
  });
  logger.log(`Health HTTP server listening on port ${healthServer.boundPort}`);

  const kafkaRunner = new LedgerKafkaRunner({
    pool,
    brokers: env.KAFKA_BROKERS,
    clientId: env.KAFKA_CLIENT_ID,
    consumer: commandConsumer,
    outboxRetentionHours: env.OUTBOX_RETENTION_HOURS,
    outboxPruneIntervalMs: env.OUTBOX_PRUNE_INTERVAL_MS,
    outboxPruneBatchSize: env.OUTBOX_PRUNE_BATCH_SIZE,
  });
  await kafkaRunner.start();

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    logger.log('Shutting down gracefully...');
    await kafkaRunner.stop();
    await healthServer.stop();
    await stopGrpc();
    await app.close();
    await pool.end();
  };

  const shutdown = async () => {
    await stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { app, server, boundPort, pool, stop };
}

if (require.main === module) {
  bootstrapLedgerService().catch((err) => {
    console.error('[LedgerService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
