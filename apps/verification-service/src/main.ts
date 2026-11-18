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
  const migrationPath = path.resolve(
    __dirname,
    'verification/infrastructure/persistence/migrations/0001_init_verification.sql',
  );
  if (fs.existsSync(migrationPath)) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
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

  const shutdown = async () => {
    console.log('[VerificationService] Shutting down gracefully...');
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
