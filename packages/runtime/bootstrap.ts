import 'reflect-metadata';
import { Logger, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ServiceConfig } from './config';
import { Postgres } from './postgres';

export async function startService(
  module: DynamicModule,
  config: ServiceConfig,
  migrationsDirectory: string,
): Promise<void> {
  const app = await NestFactory.create(module, { abortOnError: false });
  try {
    await app.get(Postgres).migrate(migrationsDirectory);
    app.enableShutdownHooks();
    await app.listen(config.PORT);
  } catch (error) {
    await app.close();
    throw error;
  }
}

export function reportStartupError(error: unknown): void {
  Logger.error(error instanceof Error ? error.constructor.name : 'Unknown startup error', 'Bootstrap');
  process.exitCode = 1;
}
