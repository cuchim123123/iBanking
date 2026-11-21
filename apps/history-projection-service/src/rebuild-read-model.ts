import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig, reportStartupError, SERVICE_CONFIG } from '@ibanking/runtime';
import { MongoReadService } from './projection/infrastructure/persistence/mongo-read.service';
import { ReadModelRebuilderService } from './projection/infrastructure/persistence/read-model-rebuilder.service';

@Module({
  providers: [
    {
      provide: SERVICE_CONFIG,
      useFactory: () => loadConfig('history-projection'),
    },
    MongoReadService,
    ReadModelRebuilderService,
  ],
})
class ReadModelRebuildCliModule {}

async function run(): Promise<void> {
  const app = await NestFactory.createApplicationContext(ReadModelRebuildCliModule, {
    logger: ['error', 'warn'],
  });
  try {
    await app.get(MongoReadService).ensureIndexes();
    const summary = await app.get(ReadModelRebuilderService).rebuild();
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } finally {
    await app.close();
  }
}

void run().catch(reportStartupError);
