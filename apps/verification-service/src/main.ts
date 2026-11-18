import * as fs from 'node:fs';
import * as path from 'node:path';
import { Pool } from 'pg';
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
  loadConfig,
  resolveContractProtoPath,
  loadGrpcClientConstructor,
  startGrpcServer,
  TransactionalOutboxRelay,
  createKafkaClient,
  parseKafkaBrokers,
  type KafkaProducer,
} from '@ibanking/runtime';
import { ClaimOtpDeliveryHandler } from './verification/application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from './verification/application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from './verification/application/commands/verify-challenge.handler';
import { PostgresVerificationUnitOfWork } from './verification/infrastructure/persistence/postgres-verification.unit-of-work';
import { VerificationGrpcController } from './verification/presentation/grpc/verification-grpc.controller';

export async function bootstrapVerificationService() {
  const env = loadConfig('verification');
  const pool = new Pool({ connectionString: env.DATABASE_URL });

  // Run SQL schema migration
  const migrationCandidates = [
    path.resolve(
      __dirname,
      'verification/infrastructure/persistence/migrations/0001_init_verification.sql',
    ),
    path.resolve(
      process.cwd(),
      'apps/verification-service/src/verification/infrastructure/persistence/migrations/0001_init_verification.sql',
    ),
    path.resolve(
      __dirname,
      '../../../../apps/verification-service/src/verification/infrastructure/persistence/migrations/0001_init_verification.sql',
    ),
  ];
  const migrationPath = migrationCandidates.find(fs.existsSync);
  if (migrationPath) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
    console.log(`[VerificationService] Executed migration from ${migrationPath}`);
  } else {
    console.warn(
      '[VerificationService] Warning: 0001_init_verification.sql migration file not found!',
    );
  }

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

  const { boundPort, stop } = await startGrpcServer(server, env.GRPC_PORT, env.GRPC_HOST);
  console.log(`[VerificationService] gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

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
      console.log('[VerificationService] Transactional outbox relay started.');
    }
  }

  const shutdown = async () => {
    console.log('[VerificationService] Shutting down gracefully...');
    if (outboxRelay) {
      await outboxRelay.stop();
    }
    if (producer) {
      await producer.disconnect();
    }
    await stop();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server, boundPort, pool, stop };
}

if (require.main === module) {
  bootstrapVerificationService().catch((err) => {
    console.error('[VerificationService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
