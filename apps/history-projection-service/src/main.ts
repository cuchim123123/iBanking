import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import { HistoryProjectionModule } from './history-projection.module';
import { ProjectorRunner } from './projection/infrastructure/messaging/projector.runner';
import { SseKafkaConsumerRunner } from './events/infrastructure/messaging/sse-kafka-consumer.runner';

async function bootstrap() {
  const logger = new Logger('HistoryProjectionBootstrap');
  const app = await NestFactory.create(HistoryProjectionModule, {
    bufferLogs: true,
  });

  const config = app.get<HistoryProjectionConfig>(SERVICE_CONFIG);

  app.enableShutdownHooks();

  const projectorRunner = app.get(ProjectorRunner);
  const sseRunner = app.get(SseKafkaConsumerRunner);

  await app.listen(config.HTTP_PORT, '0.0.0.0');
  logger.log(`History Projection Service HTTP listening on http://0.0.0.0:${config.HTTP_PORT}`);

  try {
    await projectorRunner.onApplicationBootstrap();
    logger.log('Projector Kafka runner initialized');
  } catch (err) {
    logger.warn(`Projector Kafka runner deferred: ${(err as Error).message}`);
  }

  try {
    await sseRunner.onApplicationBootstrap();
    logger.log('SSE Kafka consumer runner initialized');
  } catch (err) {
    logger.warn(`SSE Kafka consumer runner deferred: ${(err as Error).message}`);
  }

  const shutdown = async (signal: string) => {
    logger.log(`Received ${signal}, shutting down gracefully...`);
    await projectorRunner.onApplicationShutdown().catch(() => {});
    await sseRunner.onApplicationShutdown().catch(() => {});
    await app.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void bootstrap();
