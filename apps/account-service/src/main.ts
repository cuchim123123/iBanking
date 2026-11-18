import * as fs from 'node:fs';
import * as path from 'node:path';
import { Pool } from 'pg';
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
  loadConfig,
  loadGrpcClientConstructor,
  resolveContractProtoPath,
  startGrpcServer,
} from '@ibanking/runtime';
import { AccountModule } from './account/account.module';
import { AccountGrpcController } from './account/presentation/grpc/account-grpc.controller';
import { AccountCommandConsumer } from './account/presentation/messaging/account-command.consumer';
import { AccountKafkaRunner } from './account/infrastructure/messaging/account-kafka.runner';

export async function bootstrapAccountService() {
  const env = loadConfig('account');
  const pool = new Pool({ connectionString: env.DATABASE_URL });

  // Run SQL schema migration if present
  const migrationCandidates = [
    path.resolve(__dirname, 'account/infrastructure/persistence/migrations/0001_init_account.sql'),
    path.resolve(process.cwd(), 'apps/account-service/migrations/0001_init_account.sql'),
    path.resolve(
      process.cwd(),
      'apps/account-service/src/account/infrastructure/persistence/migrations/0001_init_account.sql',
    ),
    path.resolve(__dirname, '../../../../apps/account-service/migrations/0001_init_account.sql'),
  ];
  const migrationPath = migrationCandidates.find(fs.existsSync);
  if (migrationPath) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
    console.log(`[AccountService] Executed migration from ${migrationPath}`);
  } else {
    console.warn('[AccountService] Warning: 0001_init_account.sql migration file not found!');
  }

  // 1. Scaffolding NestJS HTTP Application
  const app = await NestFactory.create(AccountModule.register({ pool, config: env }));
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
  grpcServer.addService(ServiceConstructor.service, {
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
    ) => controller.releaseReservation(call, callback),
    GetReservation: (
      call: grpc.ServerUnaryCall<GetReservationRequest, GetReservationResponse>,
      callback: grpc.sendUnaryData<GetReservationResponse>,
    ) => controller.getReservation(call, callback),
  });

  const { boundPort, stop: stopGrpc } = await startGrpcServer(
    grpcServer,
    env.GRPC_PORT,
    env.GRPC_HOST,
  );
  console.log(`[AccountService] gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

  await app.listen(env.HTTP_PORT);
  console.log(`[AccountService] HTTP server listening on port ${env.HTTP_PORT}`);

  const commandConsumer = app.get(AccountCommandConsumer);
  const kafkaRunner = new AccountKafkaRunner({
    pool,
    brokers: env.KAFKA_BROKERS,
    clientId: env.KAFKA_CLIENT_ID,
    consumer: commandConsumer,
  });
  await kafkaRunner.start();

  const stop = async () => {
    console.log('[AccountService] Shutting down gracefully...');
    await kafkaRunner.stop();
    await stopGrpc();
    await app.close();
    await pool.end();
  };

  const shutdown = async () => {
    await stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { app, grpcServer, boundPort, pool, stop };
}

if (require.main === module) {
  bootstrapAccountService().catch((err) => {
    console.error('[AccountService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
