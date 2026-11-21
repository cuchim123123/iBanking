import * as path from 'node:path';
import { Logger } from '@nestjs/common';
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
  createKafkaClient,
  createPgPool,
  loadConfig,
  loadGrpcClientConstructor,
  parseKafkaBrokers,
  resolveContractProtoPath,
  resolveMigrationDirectory,
  runSqlMigrations,
  startGrpcServer,
  startHealthServer,
  TransactionalOutboxRelay,
  type KafkaProducer,
} from '@ibanking/runtime';
import { ClaimOtpDeliveryHandler } from './verification/application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from './verification/application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from './verification/application/commands/verify-challenge.handler';
import { PostgresVerificationUnitOfWork } from './verification/infrastructure/persistence/postgres-verification.unit-of-work';
import { VerificationGrpcController } from './verification/presentation/grpc/verification-grpc.controller';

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

  const uow = new PostgresVerificationUnitOfWork(pool);
  const createChallengeHandler = new CreateChallengeHandler(uow);
  const verifyChallengeHandler = new VerifyChallengeHandler(uow);
  const claimOtpDeliveryHandler = new ClaimOtpDeliveryHandler(uow);
  const controller = new VerificationGrpcController(
    createChallengeHandler,
    verifyChallengeHandler,
    claimOtpDeliveryHandler,
    env.OTP_HMAC_KEY,
  );

  const protoPath = resolveContractProtoPath('ibanking/verification/v1/verification_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.verification.v1',
    serviceName: 'VerificationService',
  });

  const server = new grpc.Server();
  server.addService(ServiceConstructor.service, {
    CreateChallenge: (
      call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
      callback: grpc.sendUnaryData<CreateChallengeResponse>,
    ) => controller.createChallenge(call, callback),
    VerifyChallenge: (
      call: grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
      callback: grpc.sendUnaryData<VerifyChallengeResponse>,
    ) => controller.verifyChallenge(call, callback),
    ClaimOtpDelivery: (
      call: grpc.ServerUnaryCall<ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse>,
      callback: grpc.sendUnaryData<ClaimOtpDeliveryResponse>,
    ) => controller.claimOtpDelivery(call, callback),
  });

  const { boundPort, stop: stopGrpc } = await startGrpcServer(server, env.GRPC_PORT, env.GRPC_HOST);
  logger.log(`gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

  const healthServer = await startHealthServer({
    host: env.GRPC_HOST,
    port: env.HTTP_PORT,
    serviceName: 'verification-service',
    checkReady: async () => {
      await pool.query('SELECT 1');
    },
  });
  logger.log(`Health HTTP server listening on port ${healthServer.boundPort}`);

  let outboxRelay: TransactionalOutboxRelay | null = null;
  let producer: KafkaProducer | null = null;
  if (env.KAFKA_BROKERS) {
    const brokers = parseKafkaBrokers(env.KAFKA_BROKERS);
    if (brokers.length > 0) {
      const kafka = createKafkaClient({
        clientId: env.KAFKA_CLIENT_ID,
        brokers,
      });
      producer = kafka.producer();
      await producer.connect();
      outboxRelay = new TransactionalOutboxRelay({
        pool,
        producer,
        tableName: 'otp_outbox_events',
        pollIntervalMs: 500,
      });
      await outboxRelay.start();
      logger.log('Transactional outbox relay started.');
    }
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    logger.log('Shutting down gracefully...');
    if (outboxRelay) {
      await outboxRelay.stop();
    }
    if (producer) {
      await producer.disconnect();
    }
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
  bootstrapVerificationService().catch((err) => {
    console.error('[VerificationService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
