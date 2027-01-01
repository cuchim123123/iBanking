import type {
  RecoverUniversityOutcomeRequest,
  RecoverUniversityOutcomeResponse,
} from '@ibanking/contracts/grpc';
import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
  GetPayerWatermarkRequest,
  GetPayerWatermarkResponse,
  ListPaymentsByPayerRequest,
  ListPaymentsByPayerResponse,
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
import { PaymentModule } from './payment/payment.module';
import { PaymentGrpcController } from './payment/presentation/grpc/payment-grpc.controller';
import { PaymentReadGrpcController } from './payment/presentation/grpc/payment-read-grpc.controller';
import { PaymentSagaReplyConsumer } from './payment/infrastructure/messaging/payment-saga-reply.consumer';
import { VerificationEventConsumer } from './payment/presentation/messaging/verification-event.consumer';
import { PaymentSagaRunner } from './payment/infrastructure/workers/payment-saga.runner';
import { PaymentKafkaRunner } from './payment/infrastructure/messaging/payment-kafka.runner';

export async function bootstrapPaymentService() {
  const logger = new Logger('PaymentService');
  const config = loadConfig('payment');

  const pool = createPgPool({
    connectionString: config.DATABASE_URL,
    timeoutMs: config.DATABASE_TIMEOUT_MS,
    poolMax: config.DATABASE_POOL_MAX,
    idleTimeoutMillis: config.DATABASE_POOL_IDLE_TIMEOUT_MS,
    logger,
    label: 'PaymentService',
  });

  const redis = createRedisClient({
    url: config.REDIS_URL,
    connectTimeoutMs: config.REDIS_CONNECT_TIMEOUT_MS,
    commandTimeoutMs: config.REDIS_COMMAND_TIMEOUT_MS,
    maxRetriesPerRequest: config.REDIS_MAX_RETRIES_PER_REQUEST,
    retryBaseMs: config.REDIS_RETRY_BASE_MS,
    retryMaxMs: config.REDIS_RETRY_MAX_MS,
    logger,
    label: 'PaymentService',
  });

  const migrationDir = resolveMigrationDirectory(
    [
      path.resolve(__dirname, 'payment/infrastructure/persistence/migrations'),
      path.resolve(
        process.cwd(),
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
      path.resolve(
        __dirname,
        '../../../../apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    ],
    'PaymentService',
  );
  await runSqlMigrations(pool, migrationDir);
  logger.log(`Applied SQL migrations from ${migrationDir}`);

  const app = await NestFactory.create(PaymentModule.register({ pool, redis, config }), {
    logger: ['error', 'warn', 'log'],
  });
  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();

  const controller = app.get(PaymentGrpcController);
  const readController = app.get(PaymentReadGrpcController);

  // Setup gRPC Server
  const protoPath = resolveContractProtoPath('ibanking/payment/v1/payment_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.payment.v1',
    serviceName: 'PaymentService',
  });

  const grpcServer = new grpc.Server();
  grpcServer.addService(
    ServiceConstructor.service,
    wrapGrpcServiceHandlers(
      {
        GetPayment: (
          call: grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>,
          callback: grpc.sendUnaryData<GetPaymentResponse>,
        ) => readController.getPayment(call, callback),
        RecoverUniversityOutcome: (
          call: grpc.ServerUnaryCall<
            RecoverUniversityOutcomeRequest,
            RecoverUniversityOutcomeResponse
          >,
          callback: grpc.sendUnaryData<RecoverUniversityOutcomeResponse>,
        ) => controller.recoverUniversityOutcome(call, callback),
        GetPaymentTimeline: (
          call: grpc.ServerUnaryCall<GetPaymentTimelineRequest, GetPaymentTimelineResponse>,
          callback: grpc.sendUnaryData<GetPaymentTimelineResponse>,
        ) => readController.getPaymentTimeline(call, callback),
        GetPayerWatermark: (
          call: grpc.ServerUnaryCall<GetPayerWatermarkRequest, GetPayerWatermarkResponse>,
          callback: grpc.sendUnaryData<GetPayerWatermarkResponse>,
        ) => readController.getPayerWatermark(call, callback),
        ListPaymentsByPayer: (
          call: grpc.ServerUnaryCall<ListPaymentsByPayerRequest, ListPaymentsByPayerResponse>,
          callback: grpc.sendUnaryData<ListPaymentsByPayerResponse>,
        ) => readController.listPaymentsByPayer(call, callback),
      },
      {
        expectedToken: config.INTERNAL_GRPC_TOKEN,
        allowedCallers: {
          GetPayment: ['history-projection-service', 'reconciliation-service'],
          GetPaymentTimeline: ['history-projection-service', 'reconciliation-service'],
          GetPayerWatermark: ['history-projection-service'],
          ListPaymentsByPayer: ['history-projection-service'],
          RecoverUniversityOutcome: ['reconciliation-service'],
        },
      },
    ),
  );

  const { boundPort, stop: stopGrpc } = await startGrpcServer(
    grpcServer,
    config.GRPC_PORT,
    config.GRPC_HOST,
  );
  logger.log(`Payment Service gRPC listening on ${config.GRPC_HOST}:${boundPort}`);

  const httpServer = await app.listen(config.PORT, '0.0.0.0');
  configureHttpServerTimeouts(httpServer);
  logger.log(`Payment Service HTTP listening on http://0.0.0.0:${config.PORT}`);

  const replyConsumer = app.get(PaymentSagaReplyConsumer);
  const verificationConsumer = app.get(VerificationEventConsumer);
  const sagaRunner = app.get(PaymentSagaRunner);
  const kafkaRunner = new PaymentKafkaRunner({
    pool,
    brokers: config.KAFKA_BROKERS,
    clientId: config.KAFKA_CLIENT_ID,
    consumer: replyConsumer,
    verificationConsumer,
    sagaRunner,
    outboxRetentionHours: config.OUTBOX_RETENTION_HOURS,
    outboxPruneIntervalMs: config.OUTBOX_PRUNE_INTERVAL_MS,
    outboxPruneBatchSize: config.OUTBOX_PRUNE_BATCH_SIZE,
  });
  await kafkaRunner.start();

  let stopped = false;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    logger.log('Shutting down Payment Service...');
    await kafkaRunner.stop();
    await stopGrpc();
    await app.close();
    await quitRedisClient(redis, logger, 'PaymentService');
    await pool.end();
  };

  process.on('SIGINT', () => void shutdown().then(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().then(() => process.exit(0)));

  return { app, grpcServer, boundPort, pool, redis, shutdown };
}

if (require.main === module) {
  bootstrapPaymentService().catch((err) => {
    console.error('Fatal bootstrap error in Payment Service:', err);
    process.exit(1);
  });
}
