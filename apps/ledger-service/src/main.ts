import * as fs from 'node:fs';
import * as path from 'node:path';
import { Pool } from 'pg';
import * as grpc from '@grpc/grpc-js';
import type {
  GetJournalRequest,
  GetJournalResponse,
  PostCaptureJournalRequest,
  PostCaptureJournalResponse,
} from '@ibanking/contracts';
import {
  loadConfig,
  resolveContractProtoPath,
  loadGrpcClientConstructor,
  startGrpcServer,
} from '@ibanking/runtime';
import { PostCaptureJournalHandler } from './ledger/application/commands/post-capture-journal/post-capture-journal.handler';
import { GetJournalHandler } from './ledger/application/queries/get-journal/get-journal.handler';
import { PostgresJournalRepository } from './ledger/infrastructure/persistence/postgres-journal.repository';
import { PostgresLedgerUnitOfWork } from './ledger/infrastructure/persistence/postgres-ledger.unit-of-work';
import { LedgerGrpcController } from './ledger/presentation/grpc/ledger-grpc.controller';

export async function bootstrapLedgerService() {
  const env = loadConfig('ledger');
  const pool = new Pool({ connectionString: env.DATABASE_URL });

  // Run SQL schema migration if present
  const migrationPath = path.resolve(
    __dirname,
    'ledger/infrastructure/persistence/migrations/0001_init_ledger.sql',
  );
  if (fs.existsSync(migrationPath)) {
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    await pool.query(migrationSql);
  }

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

  const { boundPort, stop } = await startGrpcServer(server, env.GRPC_PORT, env.GRPC_HOST);
  console.log(`[LedgerService] gRPC server listening on ${env.GRPC_HOST}:${boundPort}`);

  const shutdown = async () => {
    console.log('[LedgerService] Shutting down gracefully...');
    await stop();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server, boundPort, pool, stop };
}

if (require.main === module) {
  bootstrapLedgerService().catch((err) => {
    console.error('[LedgerService] Fatal bootstrap error:', err);
    process.exit(1);
  });
}
