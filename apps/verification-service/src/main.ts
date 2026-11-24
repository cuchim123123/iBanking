import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as grpc from '@grpc/grpc-js';
import type {
  ClaimOtpDeliveryRequest,
  ClaimOtpDeliveryResponse,
  CreateChallengeRequest,
  CreateChallengeResponse,
  VerifyChallengeRequest,
  VerifyChallengeResponse,
} from '@ibanking/contracts';
import {
  createPgPool,
  createRedisClient,
  loadConfig,
  loadGrpcClientConstructor,
  OutboxRetentionPruner,
  pingRedis,
  quitRedisClient,
  resolveContractProtoPath,
  resolveMigrationDirectory,
  runSqlMigrations,
  startGrpcServer,
  startHealthServer,
  wrapGrpcServiceHandlers,
} from '@ibanking/runtime';
import { VerificationGrpcController } from './verification/presentation/grpc/verification-grpc.controller';
import { VerificationModule } from './verification/verification.module';

export async function bootstrapVerificationService() {
  const logger = new Logger('VerificationService');
  const env = loadConfig('verification');
  const pool = createPgPool({
    connectionString: env.DATABASE_URL,
    timeoutMs: env.DATABASE_TIMEOUT_MS,
    poolMax: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: env.DATABASE_POOL_IDLE_TIMEOUT_MS,
    logger,
    label: 'VerificationService',
  });

  const redis = createRedisClient({
    url: env.REDIS_URL,
    connectTimeoutMs: env.REDIS_CONNECT_TIMEOUT_MS,
    commandTimeoutMs: env.REDIS_COMMAND_TIMEOUT_MS,
    maxRetriesPerRequest: env.REDIS_MAX_RETRIES_PER_REQUEST,
    retryBaseMs: env.REDIS_RETRY_BASE_MS,
    retryMaxMs: env.REDIS_RETRY_MAX_MS,
    logger,
    label: 'VerificationService',
  });

  const migrationDir = resolveMigrationDirectory(
    [
      path.resolve(__dirname, 'verification/infrastructure/persistence/migrations'),
      path.resolve(
        process.cwd(),
        'apps/verification-service/src/verification/infrastructure/persistence/migrations',
      ),
      path.resolve(
        __dirname,
        '../../../../apps/verification-service/src/verification/infrastructure/persistence/migrations',
      ),
    ],
    'VerificationService',
  );
  await runSqlMigrations(pool, migrationDir);
  logger.log(`Applied SQL migrations from ${migrationDir}`);

  const app = await NestFactory.createApplicationContext(
    VerificationModule.register({ pool, redis, otpKey: env.OTP_HMAC_KEY, config: env }),
    { logger: ['error', 'warn', 'log'] },
  );
  await app.init();

  const controller = app.get(VerificationGrpcController);

  const protoPath = resolveContractProtoPath('ibanking/verification/v1/verification_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.verification.v1',
    serviceName: 'VerificationService',
  });

  const server = new grpc.Server();
  server.addService(
    ServiceConstructor.service,
    wrapGrpcServiceHandlers(
      {
        CreateChallenge: (
          call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
          callback: grpc.sendUnaryData<CreateChallengeResponse>,
        ) => controller.createChallenge(call, callback),
        ReissueChallenge: (
          call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
          callback: grpc.sendUnaryData<CreateChallengeResponse>,
        ) => controller.reissueChallenge(call, callback),
        VerifyChallenge: (
          call: grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
          callback: grpc.sendUnaryData<VerifyChallengeResponse>,
        ) => controller.verifyChallenge(call, callback),
        ClaimOtpDelivery: (
          call: grpc.ServerUnaryCall<ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse>,
          callback: grpc.sendUnaryData<ClaimOtpDeliveryResponse>,
        ) => controller.claimOtpDelivery(call, callback),
      },
      {
        expectedToken: env.INTERNAL_GRPC_TOKEN,
        allowedCallers: {
          CreateChallenge: ['payment-service'],
          ReissueChallenge: ['payment-service'],
          VerifyChallenge: ['payment-service'],
          ClaimOtpDelivery: ['notification-service'],
        },
      },
    ),
  );

  const { boundPort, stop: stopGrpc } = await startGrpcServer(server, env.GRPC_PORT, env.GRPC_HOST);
  logger.log(`gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

  const healthServer = await startHealthServer({
    host: env.GRPC_HOST,
    port: env.HTTP_PORT,
    serviceName: 'verification-service',
    checkReady: async () => {
      await Promise.all([pool.query('SELECT 1'), pingRedis(redis)]);
    },
  });
  logger.log(`Health HTTP server listening on port ${healthServer.boundPort}`);

  const outboxPruner = new OutboxRetentionPruner({
    pool,
    tableName: 'otp_outbox_events',
    retentionHours: env.OUTBOX_RETENTION_HOURS,
    pruneIntervalMs: env.OUTBOX_PRUNE_INTERVAL_MS,
    batchSize: env.OUTBOX_PRUNE_BATCH_SIZE,
  });
  outboxPruner.start();

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    logger.log('Shutting down gracefully...');
    await outboxPruner.stop();
    await healthServer.stop();
    await stopGrpc();
    await app.close();
    await quitRedisClient(redis, logger, 'VerificationService');
    await pool.end();
  };

  const shutdown = async () => {
    await stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { app, server, boundPort, pool, redis, stop };
}

if (require.main === module) {
  bootstrapVerificationService().catch((err) => {
    console.error('[VerificationService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
