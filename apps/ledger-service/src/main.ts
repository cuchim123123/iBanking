import * as path from 'node:path';
import { Logger } from '@nestjs/common';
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
} from '@ibanking/runtime';
import { PostCaptureJournalHandler } from './ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import { GetJournalHandler } from './ledger/application/queries/get-journal/get-journal.handler';
import { PostgresJournalRepository } from './ledger/infrastructure/persistence/postgres-journal.repository';
import { PostgresLedgerUnitOfWork } from './ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import { LedgerGrpcController } from './ledger/presentation/grpc/ledger-grpc.controller';
import { LedgerCommandConsumer } from './ledger/presentation/messaging/ledger-command.consumer';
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

  const uow = new PostgresLedgerUnitOfWork(pool);
  const journalRepo = new PostgresJournalRepository(pool);
  const postCaptureHandler = new PostCaptureJournalHandler(uow);
  const getJournalHandler = new GetJournalHandler(journalRepo);
  const controller = new LedgerGrpcController(postCaptureHandler, getJournalHandler);

  const protoPath = resolveContractProtoPath('ibanking/ledger/v1/ledger_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.ledger.v1',
    serviceName: 'LedgerService',
  });

  const server = new grpc.Server();
  server.addService(ServiceConstructor.service, {
    PostCaptureJournal: (
      call: grpc.ServerUnaryCall<PostCaptureJournalRequest, PostCaptureJournalResponse>,
      callback: grpc.sendUnaryData<PostCaptureJournalResponse>,
    ) => controller.postCaptureJournal(call, callback),
    GetJournal: (
      call: grpc.ServerUnaryCall<GetJournalRequest, GetJournalResponse>,
      callback: grpc.sendUnaryData<GetJournalResponse>,
    ) => controller.getJournal(call, callback),
  });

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

  const commandConsumer = new LedgerCommandConsumer(uow, postCaptureHandler);
  const kafkaRunner = new LedgerKafkaRunner({
    pool,
    brokers: env.KAFKA_BROKERS,
    clientId: env.KAFKA_CLIENT_ID,
    consumer: commandConsumer,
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
    await pool.end();
  };

  const shutdown = async () => {
    await stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { server, boundPort, pool, stop };
}

if (require.main === module) {
  bootstrapLedgerService().catch((err) => {
    console.error('[LedgerService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
