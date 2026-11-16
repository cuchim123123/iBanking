import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig, type BankingConfig } from '@ibanking/runtime/config';
import { RuntimeModule } from '@ibanking/runtime/runtime.module';
import { NestFactory } from '@nestjs/core';
import { MongoReadService } from './database/mongo-read.service';
import { ReadModelRebuilderService } from './workers/read-model-rebuilder.service';

@Module({
  providers: [MongoReadService, ReadModelRebuilderService],
})
class ReadModelRebuildModule {
  static register(config: BankingConfig): DynamicModule {
    return {
      module: ReadModelRebuildModule,
      imports: [RuntimeModule.register(config)],
    };
  }
}

async function run(): Promise<void> {
  const config = loadConfig('banking');
  const app = await NestFactory.createApplicationContext(ReadModelRebuildModule.register(config), {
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
