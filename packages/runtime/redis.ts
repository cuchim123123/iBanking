import { Logger } from '@nestjs/common';
import Redis from 'ioredis';

export type RedisClient = Redis;

export const DEFAULT_REDIS_CONNECT_TIMEOUT_MS = 2_000;
export const DEFAULT_REDIS_COMMAND_TIMEOUT_MS = 1_500;
export const DEFAULT_REDIS_MAX_RETRIES_PER_REQUEST = 1;
export const DEFAULT_REDIS_RETRY_BASE_MS = 100;
export const DEFAULT_REDIS_RETRY_MAX_MS = 2_000;

export interface RedisClientFactoryOptions {
  url: string;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  maxRetriesPerRequest?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  lazyConnect?: boolean;
  logger?: Pick<Logger, 'log' | 'warn' | 'error'>;
  label: string;
}

export class RedisDependencyError extends Error {
  constructor(
    message: string,
    readonly causeError?: unknown,
  ) {
    super(message);
    this.name = 'RedisDependencyError';
  }
}

export function isRedisOomError(err: unknown): boolean {
  return err instanceof Error && /\bOOM\b/i.test(err.message);
}

export function isRedisUnavailableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return (
    err instanceof RedisDependencyError ||
    isRedisOomError(err) ||
    msg.includes('Connection is closed') ||
    msg.includes("Stream isn't writeable") ||
    msg.includes('Command timed out') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ENOTFOUND') ||
    msg.includes('LOADING') ||
    msg.includes('NOPERM') ||
    msg.includes('WRONGPASS') ||
    msg.includes('MaxRetriesPerRequestError') ||
    err.name === 'MaxRetriesPerRequestError'
  );
}

export function computeRedisRetryDelayMs(
  attempt: number,
  baseMs = DEFAULT_REDIS_RETRY_BASE_MS,
  maxMs = DEFAULT_REDIS_RETRY_MAX_MS,
): number {
  const safeAttempt = Math.max(1, attempt);
  return Math.min(baseMs * 2 ** Math.min(safeAttempt - 1, 6), maxMs);
}

/**
 * Builds an authenticated ioredis client configured for fail-closed behavior:
 * - `enableOfflineQueue: false` rejects immediately while disconnected instead of buffering
 * - strict `connectTimeout` and `commandTimeout`
 * - bounded exponential reconnect backoff (`retryBaseMs`..`retryMaxMs`)
 * - mandatory `'error'` handler preventing unhandled Node event crashes
 */
export function createRedisClient(options: RedisClientFactoryOptions): RedisClient {
  const logger = options.logger ?? new Logger(`Redis[${options.label}]`);
  const retryBaseMs = options.retryBaseMs ?? DEFAULT_REDIS_RETRY_BASE_MS;
  const retryMaxMs = options.retryMaxMs ?? DEFAULT_REDIS_RETRY_MAX_MS;

  const client = new Redis(options.url, {
    connectTimeout: options.connectTimeoutMs ?? DEFAULT_REDIS_CONNECT_TIMEOUT_MS,
    commandTimeout: options.commandTimeoutMs ?? DEFAULT_REDIS_COMMAND_TIMEOUT_MS,
    maxRetriesPerRequest: options.maxRetriesPerRequest ?? DEFAULT_REDIS_MAX_RETRIES_PER_REQUEST,
    enableOfflineQueue: false,
    enableReadyCheck: true,
    lazyConnect: options.lazyConnect ?? false,
    retryStrategy: (times: number) => computeRedisRetryDelayMs(times, retryBaseMs, retryMaxMs),
    reconnectOnError: (err: Error) => err.message.includes('READONLY'),
  });

  client.on('error', (err: Error) => {
    logger.warn(`[${options.label}] Redis client error: ${err.message}`);
  });

  client.on('ready', () => {
    logger.log(`[${options.label}] Redis connection ready`);
  });

  return client;
}

export async function pingRedis(client: RedisClient): Promise<void> {
  const res = await client.ping();
  if (res !== 'PONG') {
    throw new RedisDependencyError(`Unexpected Redis PING response: ${String(res)}`);
  }
}

export async function quitRedisClient(
  client: RedisClient | null | undefined,
  logger?: Pick<Logger, 'warn'>,
  label = 'Redis',
): Promise<void> {
  if (!client) return;
  try {
    await Promise.race([client.quit(), new Promise<void>((resolve) => setTimeout(resolve, 1_500))]);
  } catch (err) {
    logger?.warn(
      `[${label}] Graceful Redis quit failed, forcing disconnect: ${(err as Error).message}`,
    );
  } finally {
    try {
      client.disconnect();
    } catch {
      // ignore already-closed socket
    }
  }
}

export { Redis };
