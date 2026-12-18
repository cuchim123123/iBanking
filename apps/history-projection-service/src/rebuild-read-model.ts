import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  loadConfig,
  reportStartupError,
  SERVICE_CONFIG,
  type HistoryProjectionConfig,
} from '@ibanking/runtime';
import { MongoReadService } from './projection/infrastructure/persistence/mongo-read.service';
import { ReadModelRebuilderService } from './projection/infrastructure/persistence/read-model-rebuilder.service';
import { PostgresReadModelSnapshot } from './projection/infrastructure/persistence/postgres-read-model-snapshot';

@Module({
  providers: [
    {
      provide: SERVICE_CONFIG,
      useFactory: () => loadConfig('history-projection'),
    },
    MongoReadService,
    PostgresReadModelSnapshot,
    ReadModelRebuilderService,
  ],
})
class ReadModelRebuildCliModule {}

async function run(): Promise<void> {
  const app = await NestFactory.createApplicationContext(ReadModelRebuildCliModule, {
    logger: ['error', 'warn'],
  });
  try {
    if (app.get<HistoryProjectionConfig>(SERVICE_CONFIG).READ_MODEL_MODE !== 'write') {
      throw new Error('Pause projection writers and run the rebuild with READ_MODEL_MODE=write.');
    }
    await app.get(MongoReadService).ensureIndexes();
    const summary = await app.get(ReadModelRebuilderService).rebuild();
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } finally {
    await app.close();
  }
}

void run().catch(reportStartupError);
