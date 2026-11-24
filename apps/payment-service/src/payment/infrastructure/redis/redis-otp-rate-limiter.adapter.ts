import { randomUUID } from 'node:crypto';
import type { RedisClient } from '@ibanking/runtime/redis';
import type {
  OtpRateLimiterPort,
  PaymentRepositoryPort,
} from '../../application/ports/payment.ports';

const CONSUME_IF_HYDRATED_LUA = `
local zsetKey = KEYS[1]
local hydrKey = KEYS[2]
local windowStartMs = tonumber(ARGV[1])
local nowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local windowSec = tonumber(ARGV[4])
local memberId = ARGV[5]

if redis.call('EXISTS', hydrKey) == 0 then
  return { 'NEEDS_HYDRATION' }
end

-- Read-only ZCOUNT precedes ZADD so OOM under noeviction aborts before non-denyoom pruning.
local count = redis.call('ZCOUNT', zsetKey, windowStartMs, '+inf')
if count >= limit then
  redis.call('EXPIRE', zsetKey, windowSec)
  redis.call('EXPIRE', hydrKey, windowSec)
  return { 'DENIED', tostring(count) }
end

redis.call('ZADD', zsetKey, nowMs, memberId)
redis.call('ZREMRANGEBYSCORE', zsetKey, '-inf', windowStartMs - 1)
redis.call('EXPIRE', zsetKey, windowSec)
redis.call('EXPIRE', hydrKey, windowSec)
return { 'ALLOWED', tostring(count + 1) }
`;

const HYDRATE_AND_CONSUME_LUA = `
local zsetKey = KEYS[1]
local hydrKey = KEYS[2]
local windowStartMs = tonumber(ARGV[1])
local nowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local windowSec = tonumber(ARGV[4])
local newMemberId = ARGV[5]

if redis.call('EXISTS', hydrKey) == 0 then
  redis.call('SET', hydrKey, '1', 'EX', windowSec)
  for i = 6, #ARGV, 2 do
    local score = tonumber(ARGV[i])
    local seedMember = ARGV[i + 1]
    if score and seedMember then
      redis.call('ZADD', zsetKey, score, seedMember)
    end
  end
end

local count = redis.call('ZCOUNT', zsetKey, windowStartMs, '+inf')
if count >= limit then
  redis.call('EXPIRE', zsetKey, windowSec)
  redis.call('EXPIRE', hydrKey, windowSec)
  return { 'DENIED', tostring(count) }
end

redis.call('ZADD', zsetKey, nowMs, newMemberId)
redis.call('ZREMRANGEBYSCORE', zsetKey, '-inf', windowStartMs - 1)
redis.call('EXPIRE', zsetKey, windowSec)
redis.call('EXPIRE', hydrKey, windowSec)
return { 'ALLOWED', tostring(count + 1) }
`;

export function otpIssuanceRateKey(payerId: string): string {
  return `ratelimit:otp:issue:${payerId.toLowerCase()}`;
}

export function otpIssuanceHydrationKey(payerId: string): string {
  return `ratelimit:otp:hydr:${payerId.toLowerCase()}`;
}

/**
 * Ephemeral Redis sliding-window rate limiter with cold-miss / post-restart
 * durable hydration from `payment_db` (`otp_issuances` + `payments`) and fail-closed semantics.
 */
export class RedisOtpRateLimiterAdapter implements OtpRateLimiterPort {
  constructor(
    private readonly redis: RedisClient,
    private readonly paymentRepository: Pick<PaymentRepositoryPort, 'listRecentIssuanceTimestamps'>,
  ) {}

  async consumeIssuanceQuota(
    payerId: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const normalizedPayer = payerId.toLowerCase();
    const nowMs = Date.now();
    const boundedWindowSec = Math.max(1, Math.floor(windowSeconds));
    const windowStartMs = nowMs - boundedWindowSec * 1000;
    const memberId = `${nowMs}:${randomUUID()}`;
    const zsetKey = otpIssuanceRateKey(normalizedPayer);
    const hydrKey = otpIssuanceHydrationKey(normalizedPayer);

    const fastRes = (await this.redis.eval(
      CONSUME_IF_HYDRATED_LUA,
      2,
      zsetKey,
      hydrKey,
      String(windowStartMs),
      String(nowMs),
      String(limit),
      String(boundedWindowSec),
      memberId,
    )) as unknown[];

    const status = String(fastRes[0] ?? 'DENIED');
    if (status === 'ALLOWED') return true;
    if (status === 'DENIED') return false;

    const durableRows =
      (await this.paymentRepository.listRecentIssuanceTimestamps?.(
        normalizedPayer,
        boundedWindowSec,
      )) ?? [];

    const seedArgs: string[] = [];
    for (const row of durableRows) {
      seedArgs.push(String(row.createdAtMs), `pg:${row.id}`);
    }

    const hydratedRes = (await this.redis.eval(
      HYDRATE_AND_CONSUME_LUA,
      2,
      zsetKey,
      hydrKey,
      String(windowStartMs),
      String(nowMs),
      String(limit),
      String(boundedWindowSec),
      memberId,
      ...seedArgs,
    )) as unknown[];

    return String(hydratedRes[0] ?? 'DENIED') === 'ALLOWED';
  }
}
