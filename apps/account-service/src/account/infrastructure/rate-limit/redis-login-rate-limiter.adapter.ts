import { randomUUID } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import {
  isRedisUnavailableError,
  RedisDependencyError,
  type RedisClient,
} from '@ibanking/runtime/redis';
import type {
  LoginRateLimiterPort,
  LoginRateLimitRequest,
} from '../../application/ports/account.ports';

const CONSUME_LOGIN_ATTEMPTS_LUA = `
local userKey = KEYS[1]
local ipUserKey = KEYS[2]
local windowStartMs = tonumber(ARGV[1])
local nowMs = tonumber(ARGV[2])
local maxAttempts = tonumber(ARGV[3])
local windowSec = tonumber(ARGV[4])
local memberId = ARGV[5]

-- Read-only ZCOUNT avoids performing non-denyoom write commands (ZREMRANGEBYSCORE)
-- prior to ZADD, ensuring Redis strictly enforces noeviction OOM before any mutation.
local userCount = redis.call('ZCOUNT', userKey, windowStartMs, '+inf')
local ipUserCount = redis.call('ZCOUNT', ipUserKey, windowStartMs, '+inf')

if userCount >= maxAttempts or ipUserCount >= maxAttempts then
  redis.call('EXPIRE', userKey, windowSec)
  redis.call('EXPIRE', ipUserKey, windowSec)
  return 0
end

redis.call('ZADD', userKey, nowMs, memberId)
redis.call('ZADD', ipUserKey, nowMs, memberId)
redis.call('ZREMRANGEBYSCORE', userKey, '-inf', windowStartMs - 1)
redis.call('ZREMRANGEBYSCORE', ipUserKey, '-inf', windowStartMs - 1)
redis.call('EXPIRE', userKey, windowSec)
redis.call('EXPIRE', ipUserKey, windowSec)
return 1
`;

const MAX_LOCAL_MIRROR_KEYS = 2_000;

export function loginUserRateKey(username: string): string {
  return `ratelimit:login:user:${encodeURIComponent(username.trim().toLowerCase())}`;
}

export function loginIpUserRateKey(ip: string, username: string): string {
  return `ratelimit:login:ip-user:${encodeURIComponent(ip)}:${encodeURIComponent(username.trim().toLowerCase())}`;
}

function resolveClientIp(req?: LoginRateLimitRequest): string {
  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0]!.trim();
  }
  return req?.ip ?? 'unknown';
}

function buildRateKeys(
  username: string,
  req?: LoginRateLimitRequest,
): {
  userKey: string;
  ipUserKey: string;
} {
  const normalizedUser = username.trim().toLowerCase();
  const clientIp = resolveClientIp(req);
  return {
    userKey: loginUserRateKey(normalizedUser),
    ipUserKey: loginIpUserRateKey(clientIp, normalizedUser),
  };
}

/**
 * Authoritative Redis sliding-window login rate limiter paired with a bounded in-process mirror.
 * - Fails closed (`RedisDependencyError`) when Redis is unreachable, times out, or returns OOM.
 * - Preserves in-process blocking if Redis restarts and loses volatile keys mid-window.
 */
export class RedisLoginRateLimiterAdapter implements LoginRateLimiterPort {
  private readonly localMirror = new Map<string, number[]>();
  private readonly boundedWindowMs: number;
  private readonly boundedMaxAttempts: number;

  constructor(
    private readonly redis: RedisClient,
    windowMs: number = 60_000,
    maxAttempts: number = 10,
    private readonly logger?: Pick<Logger, 'warn'>,
  ) {
    this.boundedWindowMs = Math.max(1_000, windowMs);
    this.boundedMaxAttempts = Math.max(1, maxAttempts);
  }

  async consumeAttempt(
    username: string,
    req?: LoginRateLimitRequest,
    nowMs = Date.now(),
  ): Promise<boolean> {
    const { userKey, ipUserKey } = buildRateKeys(username, req);
    const windowSec = Math.max(1, Math.ceil(this.boundedWindowMs / 1000));
    const windowStartMs = nowMs - this.boundedWindowMs;
    const memberId = `${nowMs}:${randomUUID()}`;

    let rawResult: unknown;
    try {
      rawResult = await this.redis.eval(
        CONSUME_LOGIN_ATTEMPTS_LUA,
        2,
        userKey,
        ipUserKey,
        String(windowStartMs),
        String(nowMs),
        String(this.boundedMaxAttempts),
        String(windowSec),
        memberId,
      );
    } catch (err) {
      if (isRedisUnavailableError(err)) {
        throw new RedisDependencyError(
          `Redis login rate limiter unavailable: ${(err as Error).message}`,
          err,
        );
      }
      throw new RedisDependencyError(
        `Redis login rate limiter failed: ${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }

    if (Number(rawResult) !== 1) {
      return false;
    }

    return this.consumeLocalMirror([userKey, ipUserKey], nowMs);
  }

  async clearAttempts(username: string, req?: LoginRateLimitRequest): Promise<void> {
    const { userKey, ipUserKey } = buildRateKeys(username, req);
    this.localMirror.delete(userKey);
    this.localMirror.delete(ipUserKey);

    try {
      await this.redis.del(userKey, ipUserKey);
    } catch (err) {
      this.logger?.warn(
        `Best-effort Redis login rate-limit reset failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private consumeLocalMirror(keys: string[], nowMs: number): boolean {
    for (const key of keys) {
      const timestamps = (this.localMirror.get(key) ?? []).filter(
        (ts) => nowMs - ts < this.boundedWindowMs,
      );
      if (timestamps.length >= this.boundedMaxAttempts) {
        this.localMirror.set(key, timestamps);
        return false;
      }
      timestamps.push(nowMs);
      if (!this.localMirror.has(key) && this.localMirror.size >= MAX_LOCAL_MIRROR_KEYS) {
        const oldestKey = this.localMirror.keys().next().value;
        if (oldestKey !== undefined) {
          this.localMirror.delete(oldestKey);
        }
      }
      this.localMirror.set(key, timestamps);
    }
    return true;
  }
}
