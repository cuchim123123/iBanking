import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import { NestFactory } from '@nestjs/core';
import type {
  CaptureReservationRequest,
  CaptureReservationResponse,
  GetReservationRequest,
  GetReservationResponse,
  GetWalletRequest,
  GetWalletResponse,
  ReleaseReservationRequest,
  ReleaseReservationResponse,
  ReserveFundsRequest,
  ReserveFundsResponse,
} from '@ibanking/contracts';
import {
  ApiErrorFilter,
  configureHttpServerTimeouts,
  createPgPool,
  createRedisClient,
  loadConfig,
  loadGrpcClientConstructor,
  quitRedisClient,
  resolveContractProtoPath,
  resolveMigrationDirectory,
  runSqlMigrations,
  startGrpcServer,
  wrapGrpcServiceHandlers,
} from '@ibanking/runtime';
import { AccountModule } from './account/account.module';
import { AccountGrpcController } from './account/presentation/grpc/account-grpc.controller';
import { AccountCommandConsumer } from './account/infrastructure/messaging/account-command.consumer';
import { AccountKafkaRunner } from './account/infrastructure/messaging/account-kafka.runner';

export async function bootstrapAccountService() {
  const logger = new Logger('AccountService');
  const env = loadConfig('account');
  const pool = createPgPool({
    connectionString: env.DATABASE_URL,
    timeoutMs: env.DATABASE_TIMEOUT_MS,
    poolMax: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: env.DATABASE_POOL_IDLE_TIMEOUT_MS,
    logger,
    label: 'AccountService',
  });

  const migrationDir = resolveMigrationDirectory(
    [
      path.resolve(__dirname, '../migrations'),
      path.resolve(process.cwd(), 'apps/account-service/migrations'),
      path.resolve(__dirname, '../../../../apps/account-service/migrations'),
    ],
    'AccountService',
  );
  await runSqlMigrations(pool, migrationDir);
  logger.log(`Applied SQL migrations from ${migrationDir}`);

  const redis = createRedisClient({
    url: env.REDIS_URL,
    connectTimeoutMs: env.REDIS_CONNECT_TIMEOUT_MS,
    commandTimeoutMs: env.REDIS_COMMAND_TIMEOUT_MS,
    maxRetriesPerRequest: env.REDIS_MAX_RETRIES_PER_REQUEST,
    retryBaseMs: env.REDIS_RETRY_BASE_MS,
    retryMaxMs: env.REDIS_RETRY_MAX_MS,
    logger,
    label: 'AccountService',
  });

  // 1. Scaffolding NestJS HTTP Application
  const app = await NestFactory.create(AccountModule.register({ pool, redis, config: env }));
  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();

  const controller = app.get(AccountGrpcController);

  // 2. Setup gRPC Server
  const protoPath = resolveContractProtoPath('ibanking/account/v1/account_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.account.v1',
    serviceName: 'AccountService',
  });

  const grpcServer = new grpc.Server();
  grpcServer.addService(
    ServiceConstructor.service,
    wrapGrpcServiceHandlers(
      {
        GetWallet: (
          call: grpc.ServerUnaryCall<GetWalletRequest, GetWalletResponse>,
          callback: grpc.sendUnaryData<GetWalletResponse>,
        ) => controller.getWallet(call, callback),
        ReserveFunds: (
          call: grpc.ServerUnaryCall<ReserveFundsRequest, ReserveFundsResponse>,
          callback: grpc.sendUnaryData<ReserveFundsResponse>,
        ) => controller.reserveFunds(call, callback),
        CaptureReservation: (
          call: grpc.ServerUnaryCall<CaptureReservationRequest, CaptureReservationResponse>,
          callback: grpc.sendUnaryData<CaptureReservationResponse>,
        ) => controller.captureReservation(call, callback),
        ReleaseReservation: (
          call: grpc.ServerUnaryCall<ReleaseReservationRequest, ReleaseReservationResponse>,
          callback: grpc.sendUnaryData<ReleaseReservationResponse>,
        ) => {
          if (!env.INTERNAL_GRPC_TOKEN?.trim()) {
            callback({
              code: grpc.status.UNAUTHENTICATED,
              message: 'Release requires internal authentication',
            });
            return;
          }
          controller.releaseReservation(call, callback);
        },
        GetReservation: (
          call: grpc.ServerUnaryCall<GetReservationRequest, GetReservationResponse>,
          callback: grpc.sendUnaryData<GetReservationResponse>,
        ) => controller.getReservation(call, callback),
      },
      {
        expectedToken: env.INTERNAL_GRPC_TOKEN,
        allowedCallers: {
          GetWallet: ['payment-service', 'history-projection-service', 'reconciliation-service'],
          ReserveFunds: ['payment-service'],
          CaptureReservation: ['payment-service'],
          ReleaseReservation: ['payment-service'],
          GetReservation: ['payment-service', 'reconciliation-service'],
        },
      },
    ),
  );

  const { boundPort, stop: stopGrpc } = await startGrpcServer(
    grpcServer,
    env.GRPC_PORT,
    env.GRPC_HOST,
  );
  logger.log(`gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

  const httpServer = await app.listen(env.HTTP_PORT);
  configureHttpServerTimeouts(httpServer);
  logger.log(`HTTP server listening on port ${env.HTTP_PORT}`);

  const commandConsumer = app.get(AccountCommandConsumer);
  const kafkaRunner = new AccountKafkaRunner({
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
    await stopGrpc();
    await app.close();
    await quitRedisClient(redis, logger, 'AccountService');
    await pool.end();
  };

  const shutdown = async () => {
    await stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { app, grpcServer, boundPort, pool, stop };
}

if (require.main === module) {
  bootstrapAccountService().catch((err) => {
    console.error('[AccountService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
