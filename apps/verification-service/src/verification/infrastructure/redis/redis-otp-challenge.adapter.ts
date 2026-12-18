import { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import { isRedisUnavailableError, type RedisClient } from '@ibanking/runtime/redis';
import {
  ChallengeStoreUnavailableError,
  type ActiveOtpChallengeView,
  type ClaimRedisDeliveryInput,
  type ClaimRedisDeliveryResult,
  type CreateActiveChallengeInput,
  type CreateActiveChallengeResult,
  type EvaluateOtpAttemptInput,
  type EvaluateOtpAttemptResult,
  type OtpChallengeStorePort,
} from '../../application/ports/otp-challenge-store.port';

const OTP_CODE_INDEX_PREFIX = 'otp:code:';

const CREATE_OR_REISSUE_LUA = `
local challengeKey = KEYS[1]
local codeIndexKey = KEYS[2]
local deliveryKey = KEYS[3]

local paymentId = ARGV[1]
local challengeId = ARGV[2]
local payerId = ARGV[3]
local newFp = ARGV[4]
local recipientEmail = ARGV[5]
local encryptedOtpB64 = ARGV[6]
local nowMs = tonumber(ARGV[7])
local expiresAtMs = ARGV[8]
local ttlMs = tonumber(ARGV[9])
local forceReissue = ARGV[10]
local minGen = tonumber(ARGV[11] or '1')
local codeIndexPrefix = ARGV[12]
local generation = tonumber(ARGV[13])
local expectedChallengeId = ARGV[14]

local existingRaw = redis.call('HGETALL', challengeKey)
local oldFp = ''
local oldGen = 0
local oldId = ''
if #existingRaw > 0 then
  local fields = {}
  for i = 1, #existingRaw, 2 do
    fields[existingRaw[i]] = existingRaw[i + 1]
  end
  oldId = fields['challenge_id'] or ''
  oldFp = fields['fingerprint'] or ''
  oldGen = tonumber(fields['generation'] or '0')
  local existingExp = tonumber(fields['expires_at_ms'] or '0')
  local existingStatus = fields['status'] or ''
  if forceReissue ~= '1' and existingExp > nowMs and (existingStatus == 'ACTIVE' or existingStatus == 'VERIFYING') then
    return {
      'ALREADY_ACTIVE',
      fields['challenge_id'] or '',
      fields['payer_id'] or '',
      fields['expires_at_ms'] or '0',
      fields['outbox_pending'] or '0',
      fields['generation'] or '1'
    }
  end
end

if generation and expectedChallengeId ~= oldId then
  return { 'STALE_GENERATION' }
end

if redis.call('EXISTS', codeIndexKey) == 1 then
  return { 'CODE_COLLISION' }
end

local nextGen = (oldGen > 0) and (oldGen + 1) or minGen
if nextGen < minGen then
  nextGen = minGen
end
if generation then nextGen = generation end
redis.call('SET', codeIndexKey, paymentId, 'PX', ttlMs)
if oldFp ~= '' and oldFp ~= newFp then
  local oldIndex = codeIndexPrefix .. oldFp
  if redis.call('GET', oldIndex) == paymentId then
    redis.call('DEL', oldIndex)
  end
end
redis.call('DEL', challengeKey, deliveryKey)
redis.call(
  'HSET',
  challengeKey,
  'challenge_id', challengeId,
  'payment_id', paymentId,
  'payer_id', payerId,
  'fingerprint', newFp,
  'status', 'ACTIVE',
  'failed_attempts', '0',
  'generation', tostring(nextGen),
  'outbox_pending', '1',
  'created_at_ms', ARGV[7],
  'expires_at_ms', expiresAtMs,
  'verifying_key', '',
  'verifying_until_ms', '0'
)
redis.call('PEXPIRE', challengeKey, ttlMs)

redis.call(
  'HSET',
  deliveryKey,
  'challenge_id', challengeId,
  'recipient_email', recipientEmail,
  'encrypted_otp', encryptedOtpB64,
  'expires_at_ms', expiresAtMs,
  'claimed_at_ms', '',
  'lease_until_ms', '0'
)
redis.call('PEXPIRE', deliveryKey, ttlMs)

return { 'CREATED', tostring(nextGen) }
`;

const MARK_OUTBOX_PUBLISHED_LUA = `
local challengeKey = KEYS[1]
local challengeId = ARGV[1]
if redis.call('HGET', challengeKey, 'challenge_id') == challengeId then
  redis.call('HSET', challengeKey, 'outbox_pending', '0')
  return 1
end
return 0
`;

const ABORT_UNPUBLISHED_LUA = `
local challengeKey = KEYS[1]
local codeIndexKey = KEYS[2]
local deliveryKey = KEYS[3]
local paymentId = ARGV[1]
local challengeId = ARGV[2]

if redis.call('HGET', challengeKey, 'challenge_id') == challengeId then
  redis.call('DEL', challengeKey, deliveryKey)
  if redis.call('GET', codeIndexKey) == paymentId then
    redis.call('DEL', codeIndexKey)
  end
  return 1
end
return 0
`;

const CLAIM_DELIVERY_LUA = `
local challengeKey = KEYS[1]
local deliveryKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local leaseDurationMs = tonumber(ARGV[2])
local expectedChallengeId = ARGV[3]
local paymentId = ARGV[4]
local codeIndexPrefix = ARGV[5]

local chalRaw = redis.call('HGETALL', challengeKey)
if #chalRaw == 0 then
  return { 'NOT_FOUND' }
end

local chal = {}
for i = 1, #chalRaw, 2 do
  chal[chalRaw[i]] = chalRaw[i + 1]
end

local expiresAtMs = tonumber(chal['expires_at_ms'] or '0')
local challengeId = chal['challenge_id'] or ''
local status = chal['status'] or ''
local payerId = chal['payer_id'] or ''
local fingerprint = chal['fingerprint'] or ''

if expectedChallengeId ~= '' and challengeId ~= expectedChallengeId then
  return { 'SUPERSEDED', chal['expires_at_ms'] or '0' }
end

if status ~= 'ACTIVE' then
  return { 'ALREADY_CONSUMED', chal['expires_at_ms'] or '0' }
end

if nowMs >= expiresAtMs then
  redis.call('DEL', challengeKey, deliveryKey)
  local codeIndex = codeIndexPrefix .. fingerprint
  if fingerprint ~= '' and redis.call('GET', codeIndex) == paymentId then
    redis.call('DEL', codeIndex)
  end
  return { 'EXPIRED', payerId, chal['expires_at_ms'] or '0' }
end

local delivRaw = redis.call('HGETALL', deliveryKey)
if #delivRaw == 0 then
  return { 'NOT_FOUND' }
end

local deliv = {}
for i = 1, #delivRaw, 2 do
  deliv[delivRaw[i]] = delivRaw[i + 1]
end

if deliv['challenge_id'] ~= challengeId then
  return { 'SUPERSEDED', chal['expires_at_ms'] or '0' }
end

local leaseUntilMs = tonumber(deliv['lease_until_ms'] or '0')
if leaseUntilMs > nowMs then
  return { 'LEASE_ACTIVE' }
end

local nextLeaseMs = string.format('%.0f', nowMs + leaseDurationMs)
redis.call('HSET', deliveryKey, 'claimed_at_ms', ARGV[1], 'lease_until_ms', nextLeaseMs)
return {
  'CLAIMED',
  challengeId,
  deliv['recipient_email'] or '',
  deliv['encrypted_otp'] or '',
  deliv['expires_at_ms'] or '0'
}
`;

const EVALUATE_ATTEMPT_LUA = `
local challengeKey = KEYS[1]
local deliveryKey = KEYS[2]
local candidateFp = ARGV[1]
local nowMs = tonumber(ARGV[2])
local maxAttempts = tonumber(ARGV[3])
local verifyKey = ARGV[4]
local verifyLeaseMs = tonumber(ARGV[5])
local paymentId = ARGV[6]
local codeIndexPrefix = ARGV[7]
local expectedChallengeId = ARGV[8]

local function const_eq(a, b)
  if #a ~= #b then
    return false
  end
  local mismatch = 0
  for i = 1, #a do
    if string.byte(a, i) ~= string.byte(b, i) then
      mismatch = mismatch + 1
    end
  end
  return mismatch == 0
end

local chalRaw = redis.call('HGETALL', challengeKey)
if #chalRaw == 0 then
  return { 'MISSING' }
end

local chal = {}
for i = 1, #chalRaw, 2 do
  chal[chalRaw[i]] = chalRaw[i + 1]
end

local challengeId = chal['challenge_id'] or ''
local payerId = chal['payer_id'] or ''
if expectedChallengeId ~= '' and expectedChallengeId ~= challengeId then
  return { 'MISSING' }
end
local storedFp = chal['fingerprint'] or ''
local status = chal['status'] or ''
local expiresAtMs = tonumber(chal['expires_at_ms'] or '0')
local verifyingUntilMs = tonumber(chal['verifying_until_ms'] or '0')

if nowMs >= expiresAtMs then
  redis.call('DEL', challengeKey, deliveryKey)
  local codeIndex = codeIndexPrefix .. storedFp
  if storedFp ~= '' and redis.call('GET', codeIndex) == paymentId then
    redis.call('DEL', codeIndex)
  end
  return { 'EXPIRED', payerId, chal['expires_at_ms'] or '0' }
end

if status == 'VERIFYING_LOCK' then
  return { 'COMMIT_LOCKED', challengeId, payerId, storedFp, chal['expires_at_ms'] or '0', chal['generation'] or '1' }
end

if status == 'VERIFYING' then
  if verifyingUntilMs > nowMs then
    return { 'IN_FLIGHT' }
  end
end

local attemptField = 'invalid_attempt:' .. verifyKey
if verifyKey ~= '' then
  local previous = redis.call('HGET', challengeKey, attemptField)
  if previous then
    local previousFingerprint, remaining = string.match(previous, '^([^:]+):(%d+)$')
    if previousFingerprint and const_eq(candidateFp, previousFingerprint) then
      return { 'INVALID', payerId, remaining }
    end
    local currentRemaining = maxAttempts - tonumber(chal['failed_attempts'] or '0')
    return { 'INVALID', payerId, tostring(currentRemaining) }
  end
end

if const_eq(candidateFp, storedFp) then
  local leaseUntil = string.format('%.0f', nowMs + verifyLeaseMs)
  redis.call('HSET', challengeKey, 'status', 'VERIFYING', 'verifying_key', verifyKey, 'verifying_until_ms', leaseUntil)
  redis.call('DEL', deliveryKey)
  return { 'COMMIT_VERIFIED', challengeId, payerId, storedFp, chal['expires_at_ms'] or '0', chal['generation'] or '1' }
end

local failed = redis.call('HINCRBY', challengeKey, 'failed_attempts', 1)
if failed >= maxAttempts then
  local leaseUntil = string.format('%.0f', nowMs + verifyLeaseMs)
  redis.call('HSET', challengeKey, 'status', 'VERIFYING_LOCK', 'verifying_until_ms', leaseUntil)
  redis.call('DEL', deliveryKey)
  return { 'COMMIT_LOCKED', challengeId, payerId, storedFp, chal['expires_at_ms'] or '0', chal['generation'] or '1' }
end

local remaining = maxAttempts - failed
if verifyKey ~= '' then
  redis.call('HSET', challengeKey, attemptField, candidateFp .. ':' .. tostring(remaining))
end
return { 'INVALID', payerId, tostring(remaining) }
`;

const FINALIZE_CHALLENGE_LUA = `
local challengeKey = KEYS[1]
local deliveryKey = KEYS[2]
local paymentId = ARGV[1]
local challengeId = ARGV[2]
local codeIndexPrefix = ARGV[3]
if redis.call('HGET', challengeKey, 'challenge_id') ~= challengeId then
  return 0
end
local fp = redis.call('HGET', challengeKey, 'fingerprint')
redis.call('DEL', challengeKey, deliveryKey)
if fp and fp ~= '' then
  local codeIndex = codeIndexPrefix .. fp
  if redis.call('GET', codeIndex) == paymentId then
    redis.call('DEL', codeIndex)
  end
end
return 1
`;

export function otpChallengeKey(paymentId: string): string {
  return `otp:challenge:${paymentId.toLowerCase()}`;
}

export function otpDeliveryKey(paymentId: string): string {
  return `otp:delivery:${paymentId.toLowerCase()}`;
}

export function otpCodeIndexKey(fingerprintHex: string): string {
  return OTP_CODE_INDEX_PREFIX + fingerprintHex.toLowerCase();
}

/**
 * Ephemeral Redis store adapter implementing active OTP challenges, global code uniqueness (`INV-006`),
 * encrypted delivery leases, attempt lockouts, and fail-closed dependency error translation.
 */
export class RedisOtpChallengeAdapter implements OtpChallengeStorePort {
  constructor(private readonly redis: RedisClient) {}

  private async executeRedis<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (err) {
      if (isRedisUnavailableError(err)) {
        throw new ChallengeStoreUnavailableError(
          `OTP challenge store unavailable: ${(err as Error).message}`,
          err,
        );
      }
      throw err;
    }
  }

  async findActiveByPaymentId(paymentId: string): Promise<ActiveOtpChallengeView | null> {
    const normalizedId = paymentId.toLowerCase();
    const raw = await this.executeRedis(() => this.redis.hgetall(otpChallengeKey(normalizedId)));
    if (!raw || Object.keys(raw).length === 0) {
      return null;
    }
    const expiresAtMs = Number(raw.expires_at_ms ?? '0');
    const ttlSeconds = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
    return {
      challengeId: raw.challenge_id ?? '',
      paymentId: normalizedId,
      fingerprintHex: raw.fingerprint,
      payerId: raw.payer_id ?? '',
      expiresAt: new Date(expiresAtMs),
      ttlSeconds,
      outboxPending: raw.outbox_pending === '1',
      generation: Number(raw.generation ?? '1'),
    };
  }

  async tryCreateActiveChallenge(
    input: CreateActiveChallengeInput,
  ): Promise<CreateActiveChallengeResult> {
    const paymentId = input.paymentId.toLowerCase();
    const payerId = input.payerId.toLowerCase();
    const newFp = input.fingerprintHex.toLowerCase();
    const nowMs = input.nowMs ?? Date.now();
    const boundedTtlSeconds = OtpChallenge.boundedTtlSeconds(input.ttlSeconds);
    const ttlMs = boundedTtlSeconds * 1000;
    const expiresAtMs = nowMs + ttlMs;

    const raw = (await this.executeRedis(() =>
      this.redis.eval(
        CREATE_OR_REISSUE_LUA,
        3,
        otpChallengeKey(paymentId),
        otpCodeIndexKey(newFp),
        otpDeliveryKey(paymentId),
        paymentId,
        input.challengeId,
        payerId,
        newFp,
        input.recipientEmail,
        input.encryptedOtpBase64,
        String(nowMs),
        String(expiresAtMs),
        String(ttlMs),
        input.forceReissue ? '1' : '0',
        String(Math.max(1, input.minGeneration ?? (input.forceReissue ? 2 : 1))),
        OTP_CODE_INDEX_PREFIX,
        input.generation === undefined ? '' : String(input.generation),
        input.expectedChallengeId ?? '',
      ),
    )) as unknown[];

    const tag = String(raw[0] ?? '');
    if (tag === 'CODE_COLLISION' || tag === 'STALE_GENERATION') {
      return { kind: tag };
    }

    if (tag === 'ALREADY_ACTIVE') {
      const activeExpiresMs = Number(raw[3] ?? '0');
      return {
        kind: 'ALREADY_ACTIVE',
        challenge: {
          challengeId: String(raw[1] ?? ''),
          paymentId,
          payerId: String(raw[2] ?? ''),
          expiresAt: new Date(activeExpiresMs),
          ttlSeconds: Math.max(1, Math.ceil((activeExpiresMs - nowMs) / 1000)),
          outboxPending: String(raw[4] ?? '0') === '1',
          generation: Number(raw[5] ?? '1'),
        },
      };
    }

    const generation = Number(raw[1] ?? '1');
    return {
      kind: 'CREATED',
      generation,
      expiresAt: new Date(expiresAtMs),
      ttlSeconds: boundedTtlSeconds,
    };
  }

  async markOutboxPublished(paymentId: string, challengeId: string): Promise<void> {
    await this.executeRedis(() =>
      this.redis.eval(
        MARK_OUTBOX_PUBLISHED_LUA,
        1,
        otpChallengeKey(paymentId.toLowerCase()),
        challengeId,
      ),
    );
  }

  async abortUnpublishedChallenge(
    paymentId: string,
    challengeId: string,
    fingerprintHex: string,
  ): Promise<void> {
    const normalizedId = paymentId.toLowerCase();
    await this.executeRedis(() =>
      this.redis.eval(
        ABORT_UNPUBLISHED_LUA,
        3,
        otpChallengeKey(normalizedId),
        otpCodeIndexKey(fingerprintHex),
        otpDeliveryKey(normalizedId),
        normalizedId,
        challengeId,
      ),
    );
  }

  async claimDeliveryPayload(input: ClaimRedisDeliveryInput): Promise<ClaimRedisDeliveryResult> {
    const paymentId = input.paymentId.toLowerCase();
    const nowMs = input.nowMs ?? Date.now();
    const leaseDurationMs = Math.max(1, Math.floor(input.leaseDurationMs));

    const raw = (await this.executeRedis(() =>
      this.redis.eval(
        CLAIM_DELIVERY_LUA,
        2,
        otpChallengeKey(paymentId),
        otpDeliveryKey(paymentId),
        String(nowMs),
        String(leaseDurationMs),
        input.expectedChallengeId ?? '',
        paymentId,
        OTP_CODE_INDEX_PREFIX,
      ),
    )) as unknown[];

    const tag = String(raw[0] ?? 'NOT_FOUND');
    if (tag === 'NOT_FOUND') return { kind: 'NOT_FOUND' };
    if (tag === 'LEASE_ACTIVE') return { kind: 'LEASE_ACTIVE' };
    if (tag === 'SUPERSEDED') {
      return { kind: 'SUPERSEDED', expiresAt: new Date(Number(raw[1] ?? '0')) };
    }
    if (tag === 'ALREADY_CONSUMED') {
      return { kind: 'ALREADY_CONSUMED', expiresAt: new Date(Number(raw[1] ?? '0')) };
    }
    if (tag === 'EXPIRED') {
      const payerId = String(raw[1] ?? '');
      const expiresAtMs = Number(raw[2] ?? '0');
      return { kind: 'EXPIRED', payerId, expiresAt: new Date(expiresAtMs) };
    }

    return {
      kind: 'CLAIMED',
      challengeId: String(raw[1] ?? ''),
      recipientEmail: String(raw[2] ?? ''),
      encryptedOtp: Buffer.from(String(raw[3] ?? ''), 'base64'),
      expiresAt: new Date(Number(raw[4] ?? '0')),
    };
  }

  async evaluateAndLockAttempt(input: EvaluateOtpAttemptInput): Promise<EvaluateOtpAttemptResult> {
    const paymentId = input.paymentId.toLowerCase();
    const nowMs = input.nowMs ?? Date.now();
    const raw = (await this.executeRedis(() =>
      this.redis.eval(
        EVALUATE_ATTEMPT_LUA,
        2,
        otpChallengeKey(paymentId),
        otpDeliveryKey(paymentId),
        input.candidateFingerprintHex.toLowerCase(),
        String(nowMs),
        String(input.maxAttempts),
        input.verifyIdempotencyKey ?? '',
        String(Math.max(100, input.verifyLeaseMs)),
        paymentId,
        OTP_CODE_INDEX_PREFIX,
        input.expectedChallengeId ?? '',
      ),
    )) as unknown[];

    const tag = String(raw[0] ?? 'MISSING');
    if (tag === 'MISSING') return { kind: 'MISSING' };
    if (tag === 'IN_FLIGHT') return { kind: 'IN_FLIGHT' };
    if (tag === 'INVALID') {
      return {
        kind: 'INVALID',
        payerId: String(raw[1] ?? ''),
        remainingAttempts: Math.max(0, Number(raw[2] ?? '0')),
      };
    }
    if (tag === 'EXPIRED') {
      const payerId = String(raw[1] ?? '');
      const expiresAtMs = Number(raw[2] ?? '0');
      return { kind: 'EXPIRED', payerId, expiresAt: new Date(expiresAtMs) };
    }
    if (tag === 'COMMIT_VERIFIED' || tag === 'COMMIT_LOCKED') {
      const fingerprintHex = String(raw[3] ?? '');
      return {
        kind: tag,
        challengeId: String(raw[1] ?? ''),
        payerId: String(raw[2] ?? ''),
        fingerprintHex,
        expiresAt: new Date(Number(raw[4] ?? '0')),
        generation: Number(raw[5]),
      };
    }

    return { kind: 'MISSING' };
  }

  async finalizeChallenge(paymentId: string, challengeId: string): Promise<void> {
    const normalizedId = paymentId.toLowerCase();
    await this.executeRedis(() =>
      this.redis.eval(
        FINALIZE_CHALLENGE_LUA,
        2,
        otpChallengeKey(normalizedId),
        otpDeliveryKey(normalizedId),
        normalizedId,
        challengeId,
        OTP_CODE_INDEX_PREFIX,
      ),
    );
  }
}
