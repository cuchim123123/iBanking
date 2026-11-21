import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import {
  ApiErrorFilter,
  configureHttpServerTimeouts,
  SERVICE_CONFIG,
  type HistoryProjectionConfig,
} from '@ibanking/runtime';
import { HistoryProjectionModule } from './history-projection.module';

async function bootstrap() {
  const logger = new Logger('HistoryProjectionBootstrap');
  const app = await NestFactory.create(HistoryProjectionModule, {
    bufferLogs: true,
  });

  const config = app.get<HistoryProjectionConfig>(SERVICE_CONFIG);

  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();

  const httpServer = await app.listen(config.HTTP_PORT, '0.0.0.0');
  configureHttpServerTimeouts(httpServer);
  logger.log(`History Projection Service HTTP listening on http://0.0.0.0:${config.HTTP_PORT}`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`Received ${signal}, shutting down gracefully...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void bootstrap();
