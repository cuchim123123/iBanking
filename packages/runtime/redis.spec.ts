import { describe, expect, it } from 'vitest';
import {
  computeRedisRetryDelayMs,
  createRedisClient,
  isRedisOomError,
  isRedisUnavailableError,
  quitRedisClient,
  RedisDependencyError,
} from './redis';

describe('Runtime Redis factory & helpers', () => {
  it('computes bounded exponential reconnect backoff', () => {
    expect(computeRedisRetryDelayMs(1, 100, 2000)).toBe(100);
    expect(computeRedisRetryDelayMs(2, 100, 2000)).toBe(200);
    expect(computeRedisRetryDelayMs(4, 100, 2000)).toBe(800);
    expect(computeRedisRetryDelayMs(10, 100, 2000)).toBe(2000);
  });

  it('classifies OOM and disconnect/timeout errors as unavailable fail-closed errors', () => {
    expect(
      isRedisOomError(new Error("OOM command not allowed when used memory > 'maxmemory'.")),
    ).toBe(true);
    expect(
      isRedisUnavailableError(new Error("OOM command not allowed when used memory > 'maxmemory'.")),
    ).toBe(true);
    expect(
      isRedisUnavailableError(
        new Error("Stream isn't writeable and enableOfflineQueue options is false"),
      ),
    ).toBe(true);
    expect(isRedisUnavailableError(new Error('Command timed out'))).toBe(true);
    expect(isRedisUnavailableError(new RedisDependencyError('down'))).toBe(true);
    expect(isRedisUnavailableError(new Error('unrelated validation error'))).toBe(false);
  });

  it('creates lazy fail-closed client without offline queue and cleans up safely', async () => {
    const client = createRedisClient({
      url: 'redis://verification_svc:testpass@127.0.0.1:6399',
      lazyConnect: true,
      connectTimeoutMs: 500,
      commandTimeoutMs: 400,
      maxRetriesPerRequest: 1,
      label: 'UnitTestRedis',
    });

    expect(client.options.enableOfflineQueue).toBe(false);
    expect(client.options.connectTimeout).toBe(500);
    expect(client.options.commandTimeout).toBe(400);
    expect(client.options.maxRetriesPerRequest).toBe(1);
    await expect(client.ping()).rejects.toThrow();
    await quitRedisClient(client);
  });
});
