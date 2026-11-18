import * as fs from 'node:fs';
import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
} from '@ibanking/contracts';
import {
  loadConfig,
  loadGrpcClientConstructor,
  resolveContractProtoPath,
  startGrpcServer,
} from '@ibanking/runtime';
import { PaymentModule } from './payment/payment.module';
import { PaymentGrpcController } from './payment/presentation/grpc/payment-grpc.controller';
import { PaymentSagaReplyConsumer } from './payment/presentation/messaging/payment-saga-reply.consumer';
import { PaymentKafkaRunner } from './payment/infrastructure/messaging/payment-kafka.runner';

export async function bootstrapPaymentService() {
  const logger = new Logger('PaymentService');
  const config = loadConfig('payment');

  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 20,
    idleTimeoutMillis: 30000,
  });

  // Run SQL migration if exists
  const migrationCandidates = [
    path.resolve(__dirname, 'payment/infrastructure/persistence/migrations/0001_init_payment.sql'),
    path.resolve(
      process.cwd(),
      'apps/payment-service/src/payment/infrastructure/persistence/migrations/0001_init_payment.sql',
    ),
    path.resolve(
      __dirname,
      '../../../../apps/payment-service/src/payment/infrastructure/persistence/migrations/0001_init_payment.sql',
    ),
  ];
  const migrationPath = migrationCandidates.find(fs.existsSync);
  if (migrationPath) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
    console.log(`[PaymentService] Executed migration from ${migrationPath}`);
  } else {
    console.warn('[PaymentService] Warning: 0001_init_payment.sql migration file not found!');
  }

  const app = await NestFactory.create(PaymentModule.register({ pool, config }), {
    logger: ['error', 'warn', 'log'],
  });

  app.enableShutdownHooks();

  const controller = app.get(PaymentGrpcController);

  // Setup gRPC Server
  const protoPath = resolveContractProtoPath('ibanking/payment/v1/payment_service.proto');
  const ServiceConstructor = loadGrpcClientConstructor({
    protoPath,
    packageName: 'ibanking.payment.v1',
    serviceName: 'PaymentService',
  });

  const grpcServer = new grpc.Server();
  grpcServer.addService(ServiceConstructor.service, {
    GetPayment: (
      call: grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>,
      callback: grpc.sendUnaryData<GetPaymentResponse>,
    ) => controller.getPayment(call, callback),
    GetPaymentTimeline: (
      call: grpc.ServerUnaryCall<GetPaymentTimelineRequest, GetPaymentTimelineResponse>,
      callback: grpc.sendUnaryData<GetPaymentTimelineResponse>,
    ) => controller.getPaymentTimeline(call, callback),
  });

  const { boundPort, stop: stopGrpc } = await startGrpcServer(
    grpcServer,
    config.GRPC_PORT,
    config.GRPC_HOST,
  );
  logger.log(`Payment Service gRPC listening on ${config.GRPC_HOST}:${boundPort}`);

  await app.listen(config.PORT, '0.0.0.0');
  logger.log(`Payment Service HTTP listening on http://0.0.0.0:${config.PORT}`);

  const replyConsumer = app.get(PaymentSagaReplyConsumer);
  const kafkaRunner = new PaymentKafkaRunner({
    pool,
    brokers: config.KAFKA_BROKERS,
    clientId: config.KAFKA_CLIENT_ID,
    consumer: replyConsumer,
  });
  await kafkaRunner.start();

  const shutdown = async () => {
    logger.log('Shutting down Payment Service...');
    await kafkaRunner.stop();
    await stopGrpc();
    await app.close();
    await pool.end();
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { app, grpcServer, boundPort, pool, shutdown };
}

if (require.main === module) {
  bootstrapPaymentService().catch((err) => {
    console.error('Fatal bootstrap error in Payment Service:', err);
    process.exit(1);
  });
}
