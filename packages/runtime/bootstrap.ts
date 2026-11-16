import 'reflect-metadata';
import { Server as HttpServer } from 'node:http';
import { Logger, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ServiceConfig } from './config';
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
    if (server instanceof HttpServer) {
      server.keepAliveTimeout = 65_000;
      server.headersTimeout = 66_000;
    }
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
