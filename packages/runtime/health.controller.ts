import { createServer, Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Postgres } from './postgres';

export const HEALTH_READINESS_CHECK = Symbol('HEALTH_READINESS_CHECK');

export function configureHttpServerTimeouts(server: unknown): void {
  if (server instanceof HttpServer) {
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
  }
}

@Controller('health')
export class HealthController {
  constructor(private readonly db: Postgres) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.db.ping();
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    }
    return { status: 'ok' };
  }
}

@Controller('health')
export class ServiceHealthController {
  constructor(
    @Inject(HEALTH_READINESS_CHECK)
    private readonly checkReady: () => Promise<void>,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.checkReady();
    } catch {
      throw new ServiceUnavailableException('Service dependencies not ready');
    }
    return { status: 'ok' };
  }
}

export interface StandaloneHealthServerOptions {
  host?: string;
  port: number;
  serviceName: string;
  checkReady: () => Promise<void>;
}

export interface StandaloneHealthServerHandle {
  server: HttpServer;
  boundPort: number;
  stop: () => Promise<void>;
}

export async function startHealthServer(
  options: StandaloneHealthServerOptions,
): Promise<StandaloneHealthServerHandle> {
  const host = options.host ?? '0.0.0.0';
  const server = createServer(async (req, res) => {
    const url = req.url?.split('?')[0] ?? '/';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method === 'GET' && url === '/health/live') {
      res.statusCode = 200;
      res.end(JSON.stringify({ status: 'ok', service: options.serviceName }));
      return;
    }

    if (req.method === 'GET' && url === '/health/ready') {
      try {
        await options.checkReady();
        res.statusCode = 200;
        res.end(JSON.stringify({ status: 'ok', service: options.serviceName }));
      } catch {
        res.statusCode = 503;
        res.end(JSON.stringify({ status: 'unavailable', service: options.serviceName }));
      }
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ status: 'not_found' }));
  });

  configureHttpServerTimeouts(server);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? options.port;

  const stop = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { server, boundPort, stop };
}
