import { describe, expect, it, vi } from 'vitest';
import { RedisDependencyError, type RedisClient } from '@ibanking/runtime/redis';
import {
  loginIpUserRateKey,
  loginUserRateKey,
  RedisLoginRateLimiterAdapter,
} from './redis-login-rate-limiter.adapter';

describe('RedisLoginRateLimiterAdapter', () => {
  it('enforces Redis sliding window quota, resets cleanly on clearAttempts, and retains local mirror protection across Redis wipe', async () => {
    const redisStore = new Map<string, Array<{ score: number; member: string }>>();

    const mockRedis = {
      eval: vi.fn(
        async (
          _script: string,
          _numKeys: number,
          userKey: string,
          ipUserKey: string,
          windowStartStr: string,
          nowStr: string,
          maxStr: string,
          _windowSecStr: string,
          memberId: string,
        ) => {
          const windowStart = Number(windowStartStr);
          const now = Number(nowStr);
          const max = Number(maxStr);
          const prune = (key: string) =>
            (redisStore.get(key) ?? []).filter((entry) => entry.score >= windowStart);

          const userList = prune(userKey);
          const ipList = prune(ipUserKey);
          if (userList.length >= max || ipList.length >= max) {
            redisStore.set(userKey, userList);
            redisStore.set(ipUserKey, ipList);
            return 0;
          }
          userList.push({ score: now, member: memberId });
          ipList.push({ score: now, member: memberId });
          redisStore.set(userKey, userList);
          redisStore.set(ipUserKey, ipList);
          return 1;
        },
      ),
      del: vi.fn(async (...keys: string[]) => {
        let deleted = 0;
        for (const k of keys) {
          if (redisStore.delete(k)) deleted += 1;
        }
        return deleted;
      }),
    } as unknown as RedisClient;

    const limiter = new RedisLoginRateLimiterAdapter(mockRedis, 60_000, 3);
    const req = { ip: '10.1.2.3' };
    const t0 = 1_700_000_000_000;

    expect(await limiter.consumeAttempt('Student1', req, t0 + 1)).toBe(true);
    expect(await limiter.consumeAttempt('student1', req, t0 + 2)).toBe(true);
    expect(await limiter.consumeAttempt('student1', req, t0 + 3)).toBe(true);
    // 4th attempt denied by Redis
    expect(await limiter.consumeAttempt('student1', req, t0 + 4)).toBe(false);

    // Simulate volatile Redis restart/wipe mid-window: local mirror still prevents brute-force bypass
    redisStore.clear();
    expect(await limiter.consumeAttempt('student1', req, t0 + 5)).toBe(false);

    // Clear resets both Redis and local mirror
    await limiter.clearAttempts('student1', req);
    expect(redisStore.has(loginUserRateKey('student1'))).toBe(false);
    expect(redisStore.has(loginIpUserRateKey('10.1.2.3', 'student1'))).toBe(false);
    expect(await limiter.consumeAttempt('student1', req, t0 + 6)).toBe(true);
  });

  it('fails closed by throwing RedisDependencyError when Redis errors or hits OOM', async () => {
    const mockRedis = {
      eval: vi
        .fn()
        .mockRejectedValue(new Error("OOM command not allowed when used memory > 'maxmemory'.")),
      del: vi.fn(),
    } as unknown as RedisClient;

    const limiter = new RedisLoginRateLimiterAdapter(mockRedis, 60_000, 10);
    await expect(limiter.consumeAttempt('student1', { ip: '127.0.0.1' })).rejects.toThrow(
      RedisDependencyError,
    );
  });
});
