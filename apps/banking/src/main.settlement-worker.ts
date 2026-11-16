import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from '@ibanking/runtime/config';
import { SettlementWorkerModule } from './workers/settlement-worker.module';

async function bootstrap(): Promise<void> {
  const config = loadConfig('banking');
  const app = await NestFactory.create(SettlementWorkerModule.register(config));
  app.enableShutdownHooks();
  await app.listen(config.PORT);
}

void bootstrap();
