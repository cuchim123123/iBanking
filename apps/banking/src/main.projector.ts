import 'reflect-metadata';
import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { NestFactory } from '@nestjs/core';
import { MongoReadService } from './database/mongo-read.service';
import { ProjectorModule } from './workers/projector.module';

async function bootstrap(): Promise<void> {
  const config = loadConfig('banking');
  const app = await NestFactory.create(ProjectorModule.register(config), { abortOnError: false });
  try {
    await app.get(MongoReadService).ensureIndexes();
    app.enableShutdownHooks();
    await app.listen(config.PORT);
  } catch (error) {
    await app.close();
    throw error;
  }
}

void bootstrap().catch(reportStartupError);
