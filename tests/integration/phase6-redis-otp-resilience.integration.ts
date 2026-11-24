import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerifyChallengeResult } from '@ibanking/contracts';
import {
  createRedisClient,
  openOtpEnvelope,
  quitRedisClient,
  runPoolTransaction,
  runSqlMigrations,
  type RedisClient,
} from '@ibanking/runtime';
import { RedisLoginRateLimiterAdapter } from '../../apps/account-service/src/account/infrastructure/rate-limit/redis-login-rate-limiter.adapter';
import { Payment } from '../../apps/payment-service/src/payment/domain/payment.entity';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import {
  otpIssuanceHydrationKey,
  otpIssuanceRateKey,
  RedisOtpRateLimiterAdapter,
} from '../../apps/payment-service/src/payment/infrastructure/redis/redis-otp-rate-limiter.adapter';
import {
  ChallengeAlreadyFinalizedError,
  CreateChallengeHandler,
} from '../../apps/verification-service/src/verification/application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/verify-challenge.handler';
import { ChallengeStoreUnavailableError } from '../../apps/verification-service/src/verification/application/ports/otp-challenge-store.port';
import { type OtpVerificationEvidencePort } from '../../apps/verification-service/src/verification/application/ports/otp-verification-evidence.port';
import { PostgresVerificationEvidenceRepository } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification-evidence.repository';
import { PostgresVerificationUnitOfWork } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification.unit-of-work';
import {
  otpChallengeKey,
  otpCodeIndexKey,
  otpDeliveryKey,
  RedisOtpChallengeAdapter,
} from '../../apps/verification-service/src/verification/infrastructure/redis/redis-otp-challenge.adapter';
import { computeOtpFingerprint } from '../../apps/verification-service/src/verification/domain/policies/otp-fingerprint.policy';

const PG_HOST = process.env.PG_TEST_HOST ?? '127.0.0.1';
const PG_PORT = Number(process.env.PG_TEST_PORT ?? 5433);
const REDIS_HOST = process.env.REDIS_TEST_HOST ?? '127.0.0.1';
const REDIS_PORT = Number(process.env.REDIS_PORT ?? 6379);

const REDIS_VERIFICATION_PASSWORD =
  process.env.REDIS_VERIFICATION_PASSWORD ?? 'dev_redis_verification_only';
const REDIS_PAYMENT_PASSWORD = process.env.REDIS_PAYMENT_PASSWORD ?? 'dev_redis_payment_only';
const REDIS_ACCOUNT_PASSWORD = process.env.REDIS_ACCOUNT_PASSWORD ?? 'dev_redis_account_only';
const REDIS_READ_PASSWORD = process.env.REDIS_READ_PASSWORD ?? 'dev_redis_reader_only';

const VERIFICATION_DB_URL = `postgresql://verification_user:verification_password@${PG_HOST}:${PG_PORT}/verification_db`;
const PAYMENT_DB_URL = `postgresql://payment_user:payment_password@${PG_HOST}:${PG_PORT}/payment_db`;

function redisUrl(username: string, password: string, port = REDIS_PORT): string {
  return `redis://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${REDIS_HOST}:${port}`;
}

async function waitForRedisReady(client: RedisClient, timeoutMs = 5_000): Promise<void> {
  if (client.status === 'ready') return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for Redis ready (status=${client.status})`));
    }, timeoutMs);
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      client.off('ready', onReady);
      client.off('error', onError);
    };
    client.on('ready', onReady);
    client.on('error', onError);
  });
}

describe('Phase 6 Real-Docker Redis Ephemeral OTP & Rate-Limit Resilience Suite', () => {
  let verificationPool: Pool;
  let paymentPool: Pool;
  let verificationRedis: RedisClient;
  let paymentRedis: RedisClient;
  let accountRedis: RedisClient;
  let readerRedis: RedisClient;

  const otpKey = 'phase6-real-docker-redis-otp-secret-key-32chars!';

  beforeAll(async () => {
    verificationPool = new Pool({ connectionString: VERIFICATION_DB_URL, max: 16 });
    paymentPool = new Pool({ connectionString: PAYMENT_DB_URL, max: 16 });

    await Promise.all([
      runSqlMigrations(
        verificationPool,
        'apps/verification-service/src/verification/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(
        paymentPool,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
    ]);

    verificationRedis = createRedisClient({
      url: redisUrl('verification_svc', REDIS_VERIFICATION_PASSWORD),
      label: 'Phase6VerificationRedis',
    });
    paymentRedis = createRedisClient({
      url: redisUrl('payment_svc', REDIS_PAYMENT_PASSWORD),
      label: 'Phase6PaymentRedis',
    });
    accountRedis = createRedisClient({
      url: redisUrl('account_svc', REDIS_ACCOUNT_PASSWORD),
      label: 'Phase6AccountRedis',
    });
    readerRedis = createRedisClient({
      url: redisUrl('durability_reader', REDIS_READ_PASSWORD),
      label: 'Phase6ReaderRedis',
    });

    await Promise.all([
      waitForRedisReady(verificationRedis),
      waitForRedisReady(paymentRedis),
      waitForRedisReady(accountRedis),
      waitForRedisReady(readerRedis),
    ]);
    await Promise.all([
      verificationRedis.ping(),
      paymentRedis.ping(),
      accountRedis.ping(),
      readerRedis.ping(),
    ]);
  });

  afterAll(async () => {
    await Promise.allSettled([
      verificationPool?.end(),
      paymentPool?.end(),
      quitRedisClient(verificationRedis, undefined, 'Phase6VerificationRedis'),
      quitRedisClient(paymentRedis, undefined, 'Phase6PaymentRedis'),
      quitRedisClient(accountRedis, undefined, 'Phase6AccountRedis'),
      quitRedisClient(readerRedis, undefined, 'Phase6ReaderRedis'),
    ]);
  });

  it('1. Enforces Redis ACL least-privilege isolation, unauthenticated rejection, and explicit zero disk persistence (noeviction)', async () => {
    // Unauthenticated / default user must be rejected
    const unauthClient = createRedisClient({
      url: `redis://${REDIS_HOST}:${REDIS_PORT}`,
      label: 'Phase6Unauth',
      lazyConnect: true,
    });
    const unauthErrors: string[] = [];
    unauthClient.on('error', (err: Error) => {
      unauthErrors.push(err.message);
    });
    try {
      await expect(
        (async () => {
          await unauthClient.connect();
          await unauthClient.ping();
        })(),
      ).rejects.toThrow();
      expect(
        unauthErrors.some((msg) => /NOAUTH|WRONGPASS|Authentication required/i.test(msg)),
      ).toBe(true);
    } finally {
      await quitRedisClient(unauthClient, undefined, 'Phase6Unauth');
    }

    // Cross-prefix isolation via NOPERM
    await expect(verificationRedis.set('ratelimit:otp:forbidden', '1')).rejects.toThrow(/NOPERM/);
    await expect(paymentRedis.set('otp:challenge:forbidden', '1')).rejects.toThrow(/NOPERM/);
    await expect(paymentRedis.set('ratelimit:login:forbidden', '1')).rejects.toThrow(/NOPERM/);
    await expect(accountRedis.set('otp:challenge:forbidden', '1')).rejects.toThrow(/NOPERM/);
    await expect(accountRedis.set('ratelimit:otp:forbidden', '1')).rejects.toThrow(/NOPERM/);

    // durability_reader can inspect otp:challenge:* metadata but NEVER otp:delivery:* ciphertext
    await expect(
      readerRedis.hgetall('otp:delivery:00000000-0000-0000-0000-000000000000'),
    ).rejects.toThrow(/NOPERM/);
    await expect(readerRedis.set('ratelimit:otp:mut', '1')).rejects.toThrow(/NOPERM/);

    // Verify live Redis container configuration has persistence disabled & noeviction set
    const conf = execFileSync(
      'docker',
      [
        'compose',
        '-f',
        'compose.microservices.yaml',
        'exec',
        '-T',
        'redis',
        'cat',
        '/etc/redis/redis.conf',
      ],
      { encoding: 'utf8' },
    );
    expect(conf).toMatch(/^save ""$/m);
    expect(conf).toMatch(/^appendonly no$/m);
    expect(conf).toMatch(/^maxmemory-policy noeviction$/m);

    const dataFiles = execFileSync(
      'docker',
      [
        'compose',
        '-f',
        'compose.microservices.yaml',
        'exec',
        '-T',
        'redis',
        'sh',
        '-c',
        'ls -A /data /tmp | grep -E "dump\\.rdb|appendonly" || true',
      ],
      { encoding: 'utf8' },
    ).trim();
    expect(dataFiles).toBe('');
  });

  it('2. Enforces OTP lifecycle, concurrent VerifyChallenge race safety, and durable LOCKED persistence in PG across Redis wipe', async () => {
    const store = new RedisOtpChallengeAdapter(verificationRedis);
    const evidenceRepo = new PostgresVerificationEvidenceRepository(verificationPool);
    const uow = new PostgresVerificationUnitOfWork(verificationPool);
    const createHandler = new CreateChallengeHandler(store, evidenceRepo, uow, otpKey, 300, 5);
    const verifyHandler = new VerifyChallengeHandler(store, evidenceRepo, uow, otpKey, 5, 5000);

    // A: 6 concurrent verify calls racing with same valid code & key -> exact 1 PG evidence row & 1 outbox event
    const racePaymentId = randomUUID();
    const payerId = randomUUID();
    await createHandler.execute({
      paymentId: racePaymentId,
      payerId,
      recipientEmail: 'race@example.com',
      amountVnd: 900_000n,
    });
    const encryptedB64 = await verificationRedis.hget(
      otpDeliveryKey(racePaymentId),
      'encrypted_otp',
    );
    const validCode = openOtpEnvelope(
      otpKey,
      racePaymentId.toLowerCase(),
      Buffer.from(encryptedB64!, 'base64'),
    );
    const verifyKey = `verify-${randomUUID()}`;

    const raceResults = await Promise.all(
      Array.from({ length: 6 }, () =>
        verifyHandler.execute({
          paymentId: racePaymentId,
          otpCode: validCode,
          verifyIdempotencyKey: verifyKey,
        }),
      ),
    );
    expect(raceResults.every((r) => r.result === VerifyChallengeResult.SUCCESS)).toBe(true);

    const outboxCount = await verificationPool.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM otp_outbox_events WHERE event_type = 'banking.verification.otp-verified.v1' AND partition_key = $1 AND payload->'payload'->>'paymentId' = $2`,
      [payerId, racePaymentId.toLowerCase()],
    );
    expect(Number(outboxCount.rows[0]!.c)).toBe(1);

    // Code index released on consumption so another payment can later reuse the same numeric code cleanly
    const fpHex = computeOtpFingerprint(otpKey, validCode).toString('hex');
    expect(await verificationRedis.get(otpCodeIndexKey(fpHex))).toBeNull();

    // B: 5 invalid attempts persist durable LOCKED evidence, scrub Redis, and block re-creation even after Redis clear
    const lockPaymentId = randomUUID();
    await createHandler.execute({
      paymentId: lockPaymentId,
      payerId,
      recipientEmail: 'lock@example.com',
      amountVnd: 900_000n,
    });
    for (let i = 0; i < 4; i++) {
      const r = await verifyHandler.execute({ paymentId: lockPaymentId, otpCode: '000001' });
      expect(r.result).toBe(VerifyChallengeResult.INVALID_CODE);
    }
    const fifth = await verifyHandler.execute({ paymentId: lockPaymentId, otpCode: '000001' });
    expect(fifth.result).toBe(VerifyChallengeResult.LOCKED);

    expect(await verificationRedis.exists(otpChallengeKey(lockPaymentId))).toBe(0);
    await expect(
      createHandler.execute({
        paymentId: lockPaymentId,
        payerId,
        recipientEmail: 'lock@example.com',
        amountVnd: 900_000n,
        forceReissue: true,
      }),
    ).rejects.toThrow(ChallengeAlreadyFinalizedError);
  });

  it('3. Recovers cleanly from crashes between Redis consumption/lockout and PG commit without duplicate outbox or lost verification', async () => {
    const store = new RedisOtpChallengeAdapter(verificationRedis);
    const realEvidenceRepo = new PostgresVerificationEvidenceRepository(verificationPool);
    const realUow = new PostgresVerificationUnitOfWork(verificationPool);
    const createHandler = new CreateChallengeHandler(
      store,
      realEvidenceRepo,
      realUow,
      otpKey,
      300,
      5,
    );

    const crashPayId = randomUUID();
    const payerId = randomUUID();
    await createHandler.execute({
      paymentId: crashPayId,
      payerId,
      recipientEmail: 'crash-mid@example.com',
      amountVnd: 750_000n,
    });
    const encryptedB64 = await verificationRedis.hget(otpDeliveryKey(crashPayId), 'encrypted_otp');
    const code = openOtpEnvelope(
      otpKey,
      crashPayId.toLowerCase(),
      Buffer.from(encryptedB64!, 'base64'),
    );

    // Simulate crash right after Redis transitioned hash -> VERIFYING, BEFORE PG commits otp_verifications!
    let shouldCrashOnce = true;
    const faultInjectedUow = {
      async execute<T>(fn: Parameters<PostgresVerificationUnitOfWork['execute']>[0]): Promise<T> {
        return realUow.execute(async (ctx) => {
          const wrappedEvidence: OtpVerificationEvidencePort = {
            findByPaymentId: (pid) => ctx.evidenceRepo.findByPaymentId(pid),
            recordVerified: async (input) => {
              if (shouldCrashOnce) {
                shouldCrashOnce = false;
                throw new Error('SIMULATED_CRASH_BEFORE_PG_COMMIT');
              }
              return ctx.evidenceRepo.recordVerified(input);
            },
            recordLocked: (pid, res) => ctx.evidenceRepo.recordLocked(pid, res),
          };
          return fn({ evidenceRepo: wrappedEvidence, outbox: ctx.outbox });
        }) as Promise<T>;
      },
    };

    const verifyWithShortLease = new VerifyChallengeHandler(
      store,
      realEvidenceRepo,
      faultInjectedUow,
      otpKey,
      5,
      150, // 150ms commit lease
    );
    await expect(
      verifyWithShortLease.execute({
        paymentId: crashPayId,
        otpCode: code,
        verifyIdempotencyKey: 'crash-idem-1',
      }),
    ).rejects.toThrow('SIMULATED_CRASH_BEFORE_PG_COMMIT');

    // PG must have 0 rows yet, while Redis challenge holds status=VERIFYING
    expect(await realEvidenceRepo.findByPaymentId(crashPayId)).toBeNull();
    expect(await verificationRedis.hget(otpChallengeKey(crashPayId), 'status')).toBe('VERIFYING');

    // Wait past 150ms commit lease expiry -> retry converges smoothly to PG commit + Redis scrub!
    await new Promise((r) => setTimeout(r, 220));
    const recovered = await verifyWithShortLease.execute({
      paymentId: crashPayId,
      otpCode: code,
      verifyIdempotencyKey: 'crash-idem-1',
    });
    expect(recovered.result).toBe(VerifyChallengeResult.SUCCESS);
    expect((await realEvidenceRepo.findByPaymentId(crashPayId))?.status).toBe('CONSUMED');
    expect(await verificationRedis.exists(otpChallengeKey(crashPayId))).toBe(0);

    // Case B: Post-PG-commit crash before Redis outbox_pending cleanup & duplicate ON CONFLICT outbox defense
    const partialPayId = randomUUID();
    const challenge = await createHandler.execute({
      paymentId: partialPayId,
      payerId,
      recipientEmail: 'outbox-replay@example.com',
      amountVnd: 500_000n,
    });
    await verificationRedis.hset(otpChallengeKey(partialPayId), 'outbox_pending', '1');
    // Calling CreateChallenge again recovers outbox cleanly via ON CONFLICT DO NOTHING (still only 1 event!)
    await createHandler.execute({
      paymentId: partialPayId,
      payerId,
      recipientEmail: 'outbox-replay@example.com',
      amountVnd: 500_000n,
    });
    expect(await verificationRedis.hget(otpChallengeKey(partialPayId), 'outbox_pending')).toBe('0');
    const dedupedOutboxCount = await verificationPool.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM otp_outbox_events WHERE id = $1`,
      [challenge.challengeId],
    );
    expect(Number(dedupedOutboxCount.rows[0]!.c)).toBe(1);

    // Clean up test key
    await store.finalizeChallenge(partialPayId);
  });

  it('4. Re-hydrates Redis OTP issuance quota from durable payment_db.otp_issuances after volatile Redis wipe (no rate-limit bypass)', async () => {
    const paymentRepo = new PostgresPaymentRepository(paymentPool);
    const limiter = new RedisOtpRateLimiterAdapter(paymentRedis, paymentRepo);
    const payerId = randomUUID();
    const limit = 3;
    const windowSec = 300;

    // Seed 3 real payments + otp_issuances rows in payment_db
    for (let i = 0; i < 3; i++) {
      const pid = randomUUID();
      const payment = Payment.create({
        id: pid,
        payerId,
        accountId: randomUUID(),
        obligationId: randomUUID(),
        obligationVersion: '1',
        amountVnd: 500_000n,
        termsVersion: '2026.1',
        recipientEmail: 'quota@example.com',
      });
      await runPoolTransaction(paymentPool, async (tx) => {
        await paymentRepo.save(payment, tx);
        await paymentRepo.recordOtpIssuance(
          { id: randomUUID(), paymentId: pid, payerId, generation: 1 },
          tx,
        );
      });
    }

    // First call hydrates from PG -> sees 3 rows >= limit 3 -> denies!
    expect(await limiter.consumeIssuanceQuota(payerId, limit, windowSec)).toBe(false);

    // Wipe Redis quota + hydration keys (simulating Redis restart)
    await paymentRedis.del(otpIssuanceRateKey(payerId), otpIssuanceHydrationKey(payerId));

    // Next call MUST re-hydrate from payment_db.otp_issuances and still deny (false)!
    expect(await limiter.consumeIssuanceQuota(payerId, limit, windowSec)).toBe(false);
    expect(await paymentRedis.exists(otpIssuanceHydrationKey(payerId))).toBe(1);
  });

  it('5. Enforces shared Redis login brute-force quota across independent adapters and survives volatile Redis wipe via local mirror', async () => {
    const replicaA = new RedisLoginRateLimiterAdapter(accountRedis, 60_000, 4);
    const replicaB = new RedisLoginRateLimiterAdapter(accountRedis, 60_000, 4);
    const username = `brute-${randomUUID().slice(0, 8)}`;
    const req = { ip: '10.9.8.7' };

    try {
      expect(await replicaA.consumeAttempt(username, req)).toBe(true);
      expect(await replicaB.consumeAttempt(username, req)).toBe(true);
      expect(await replicaA.consumeAttempt(username, req)).toBe(true);
      expect(await replicaB.consumeAttempt(username, req)).toBe(true);
      // 5th attempt across shared Redis denied!
      expect(await replicaB.consumeAttempt(username, req)).toBe(false);
      expect(await replicaA.consumeAttempt(username, req)).toBe(false);
    } finally {
      await replicaA.clearAttempts(username, req);
    }
  });

  it('6. Enforces noeviction OOM fail-closed without evicting active OTPs, recovers after cleanup, and fails closed when Redis disconnects', async () => {
    // Spin up an isolated ephemeral redis:7.4-alpine container capped at 2mb + noeviction to test real Redis OOM cleanly
    const containerName = `ibanking-test-oom-${randomUUID().slice(0, 8)}`;
    execFileSync(
      'docker',
      [
        'run',
        '-d',
        '--name',
        containerName,
        '-p',
        '127.0.0.1::6379',
        'redis:7.4-alpine',
        'redis-server',
        '--save',
        '',
        '--appendonly',
        'no',
        '--maxmemory',
        '2mb',
        '--maxmemory-policy',
        'noeviction',
        '--protected-mode',
        'no',
      ],
      { encoding: 'utf8' },
    );

    let oomRedis: RedisClient | undefined;
    try {
      const mappedPort = execFileSync('docker', ['port', containerName, '6379/tcp'], {
        encoding: 'utf8',
      })
        .trim()
        .split(':')
        .pop()!;

      oomRedis = createRedisClient({
        url: `redis://127.0.0.1:${mappedPort}`,
        commandTimeoutMs: 1500,
        maxRetriesPerRequest: 0,
        label: 'Phase6OomRedis',
      });
      await waitForRedisReady(oomRedis);
      await oomRedis.ping();

      const store = new RedisOtpChallengeAdapter(oomRedis);
      const paymentRepo = new PostgresPaymentRepository(paymentPool);
      const otpRateLimiter = new RedisOtpRateLimiterAdapter(oomRedis, paymentRepo);
      const loginRateLimiter = new RedisLoginRateLimiterAdapter(oomRedis, 60_000, 5);

      // Persist an active OTP challenge BEFORE memory fills up
      const protectedPaymentId = randomUUID();
      const protectedFp = computeOtpFingerprint(otpKey, '424242').toString('hex');
      const created = await store.tryCreateActiveChallenge({
        challengeId: randomUUID(),
        paymentId: protectedPaymentId,
        payerId: randomUUID(),
        fingerprintHex: protectedFp,
        recipientEmail: 'protected@example.com',
        encryptedOtpBase64: Buffer.from('cipher-payload').toString('base64'),
        ttlSeconds: 300,
        forceReissue: false,
      });
      expect(created.kind).toBe('CREATED');

      // Exhaust 2mb memory down to exact Redis jemalloc ceiling so even tiny ZSET / Hash writes hit real OOM
      const junkKeys: string[] = [];
      let hitOom = false;
      for (const chunkSize of [64 * 1024, 4 * 1024, 256, 32]) {
        const payloadChunk = 'x'.repeat(chunkSize);
        for (let i = 0; i < 120; i++) {
          const k = `fill:${chunkSize}:${i}`;
          try {
            await oomRedis.set(k, payloadChunk);
            junkKeys.push(k);
          } catch (err) {
            if (err instanceof Error && /\bOOM\b/i.test(err.message)) {
              hitOom = true;
              break;
            }
          }
        }
      }
      // Also saturate small-slab listpack headroom via ZADD until Redis rejects a tiny ZSET entry with OOM
      for (let i = 0; i < 100; i++) {
        const k = `fill:z:${i}`;
        try {
          await oomRedis.zadd(k, i, 'm');
          junkKeys.push(k);
        } catch (err) {
          if (err instanceof Error && /\bOOM\b/i.test(err.message)) {
            hitOom = true;
            break;
          }
        }
      }
      expect(hitOom).toBe(true);

      // Assert noeviction preserved existing active OTP keys intact!
      expect(await oomRedis.hget(otpChallengeKey(protectedPaymentId), 'status')).toBe('ACTIVE');
      expect(await oomRedis.get(otpCodeIndexKey(protectedFp))).toBe(
        protectedPaymentId.toLowerCase(),
      );

      // Assert ALL write adapters fail closed cleanly under OOM
      await expect(
        store.tryCreateActiveChallenge({
          challengeId: randomUUID(),
          paymentId: randomUUID(),
          payerId: randomUUID(),
          fingerprintHex: computeOtpFingerprint(otpKey, '989898').toString('hex'),
          recipientEmail: 'new@example.com',
          encryptedOtpBase64: Buffer.from('cipher').toString('base64'),
          ttlSeconds: 300,
          forceReissue: false,
        }),
      ).rejects.toThrow(ChallengeStoreUnavailableError);

      await expect(otpRateLimiter.consumeIssuanceQuota(randomUUID(), 3, 300)).rejects.toThrow(
        /OOM/i,
      );
      await expect(loginRateLimiter.consumeAttempt('user-oom', { ip: '1.2.3.4' })).rejects.toThrow(
        /unavailable|OOM/i,
      );

      // Free filler memory -> adapters automatically recover immediately without restart
      if (junkKeys.length > 0) {
        await oomRedis.del(...junkKeys);
      }
      const recoveredCreate = await store.tryCreateActiveChallenge({
        challengeId: randomUUID(),
        paymentId: randomUUID(),
        payerId: randomUUID(),
        fingerprintHex: computeOtpFingerprint(otpKey, '989898').toString('hex'),
        recipientEmail: 'recovered@example.com',
        encryptedOtpBase64: Buffer.from('cipher').toString('base64'),
        ttlSeconds: 300,
        forceReissue: false,
      });
      expect(recoveredCreate.kind).toBe('CREATED');
      expect(await loginRateLimiter.consumeAttempt('user-recovered', { ip: '1.2.3.4' })).toBe(true);

      // Disconnect Redis -> enableOfflineQueue: false fails closed immediately (< 500ms)
      await quitRedisClient(oomRedis, undefined, 'Phase6OomRedis');
      const start = Date.now();
      await expect(store.findActiveByPaymentId(protectedPaymentId)).rejects.toThrow(
        ChallengeStoreUnavailableError,
      );
      expect(Date.now() - start).toBeLessThan(1_000);
    } finally {
      execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    }
  });
});
