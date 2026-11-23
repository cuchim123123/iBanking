import 'reflect-metadata';
import { Logger, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ServiceConfig } from './config';
import { configureHttpServerTimeouts } from './health.controller';
import { Postgres } from './postgres';
import { ApiErrorFilter } from './http-errors';

export async function startService(
  module: DynamicModule,
  config: ServiceConfig,
  migrationsDirectory: string,
  errorFilter = new ApiErrorFilter(),
): Promise<void> {
  const app = await NestFactory.create(module, { abortOnError: false });
  try {
    await app.get(Postgres).migrate(migrationsDirectory);
    app.useGlobalFilters(errorFilter);
    app.enableShutdownHooks();
    const server: unknown = await app.listen(config.PORT);
    // Keep server idle keep-alive above upstream proxies and Undici's 5s default window to avoid half-closed socket resets.
    configureHttpServerTimeouts(server);
  } catch (error) {
    await app.close();
    throw error;
  }
}

export function reportStartupError(error: unknown): void {
  Logger.error(
    error instanceof Error ? error.constructor.name : 'Unknown startup error',
    'Bootstrap',
  );
  process.exitCode = 1;
}
