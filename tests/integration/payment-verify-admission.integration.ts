import { OtpChallengeIssuance } from '../../apps/verification-service/src/verification/application/commands/shared/otp-challenge-issuance';
import { HmacOtpFingerprint } from '../../apps/payment-service/src/payment/infrastructure/otp-fingerprint.adapter';
import { PaymentOtpTransitionService } from '../../apps/payment-service/src/payment/application/commands/shared/payment-otp-transition.service';
import { PostgresPaymentRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository';
import { PostgresPaymentSagaRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository';
import { PostgresVerifyOperationRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-verify-operation.repository';
import { PostgresPaymentOutboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-outbox.repository';
import { PostgresConsumerInboxRepository as PostgresPaymentInboxRepository } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-consumer-inbox.repository';
import { PostgresPaymentUnitOfWork } from '../../apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.unit-of-work';
import { ProcessVerificationEventHandler } from '../../apps/payment-service/src/payment/application/commands/process-verification-event/process-verification-event.handler';
import { VerificationEventConsumer } from '../../apps/payment-service/src/payment/presentation/messaging/verification-event.consumer';
import { VerifyOtpCommand } from '../../apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.command';
import { VerifyOtpHandler } from '../../apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.handler';
import { ReissueChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/reissue-challenge/reissue-challenge.handler';
import { CreateChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/create-challenge/create-challenge.handler';
import { VerifyChallengeHandler } from '../../apps/verification-service/src/verification/application/commands/verify-challenge/verify-challenge.handler';
import { PostgresVerificationUnitOfWork } from '../../apps/verification-service/src/verification/infrastructure/persistence/postgres-verification.unit-of-work';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import {
  createRedisClient,
  quitRedisClient,
  runSqlMigrations,
  type RedisClient,
} from '@ibanking/runtime';
import { verificationEventEnvelopeSchema } from '@ibanking/contracts';
import { Payment, PaymentSaga } from '../../apps/payment-service/src/payment/domain';
import type { OtpVerificationPort } from '../../apps/payment-service/src/payment/application/ports/otp-verification.port';
import { NodeOtpCryptography } from '../../apps/verification-service/src/verification/infrastructure/crypto/node-otp-cryptography.adapter';
import {
  RedisOtpChallengeAdapter,
  otpDeliveryKey,
  otpChallengeKey,
} from '../../apps/verification-service/src/verification/infrastructure/redis/redis-otp-challenge.adapter';

describe('Durable VERIFY admission across Payment and Verification', () => {
  const pg = {
    host: process.env.PG_TEST_HOST ?? '127.0.0.1',
    port: Number(process.env.PG_TEST_PORT ?? 5433),
  };
  const db = new Pool({
    ...pg,
    database: 'payment_db',
    user: 'payment_user',
    password: 'payment_password',
  });
  const owner = new Pool({
    ...pg,
    database: 'verification_db',
    user: 'verification_user',
    password: 'verification_password',
  });
  let redis: RedisClient;
  const payments = new PostgresPaymentRepository(db);
  const sagas = new PostgresPaymentSagaRepository(db);
  const operations = new PostgresVerifyOperationRepository(db, 10000);
  const uow = new PostgresPaymentUnitOfWork(db);
  const outbox = new PostgresPaymentOutboxRepository();
  const transitions = new PaymentOtpTransitionService(payments, sagas, outbox, () => new Date());
  const ownerUow = new PostgresVerificationUnitOfWork(owner);
  const crypto = new NodeOtpCryptography('admission-testing-verification-key-32-bytes');
  const fingerprints = new HmacOtpFingerprint('payment-test-key-for-durable-admission');
  const conflict = { error: 'IDEMPOTENCY_KEY_CONFLICT' };

  beforeAll(async () => {
    redis = createRedisClient({
      url: `redis://verification_svc:${encodeURIComponent(process.env.REDIS_VERIFICATION_PASSWORD ?? 'dev_redis_verification_only')}@${process.env.REDIS_TEST_HOST ?? '127.0.0.1'}:${process.env.REDIS_PORT ?? 6379}`,
      label: 'AdmissionRedis',
    });
    await Promise.all([
      redis.status === 'ready' ? undefined : once(redis, 'ready'),
      runSqlMigrations(
        db,
        'apps/payment-service/src/payment/infrastructure/persistence/migrations',
      ),
      runSqlMigrations(
        owner,
        'apps/verification-service/src/verification/infrastructure/persistence/migrations',
      ),
    ]);
  });
  afterAll(async () => {
    await Promise.all([db.end(), owner.end(), quitRedisClient(redis, undefined, 'AdmissionRedis')]);
  });

  function harness() {
    const store = new RedisOtpChallengeAdapter(redis);
    const issue = new OtpChallengeIssuance(store, ownerUow, crypto);
    const verify = new VerifyChallengeHandler(store, ownerUow, crypto);
    const wake = { notifyRunnable: vi.fn() };
    const invoke: OtpVerificationPort['verifyChallenge'] = async ({
      paymentId,
      key,
      otp,
      generation,
    }) => {
      const reply = await verify.execute({
        paymentId,
        otpCode: otp,
        verifyIdempotencyKey: key,
        expectedGeneration: generation ?? undefined,
      });
      if (reply.result === 'NOT_FOUND')
        return { result: 'NOT_FOUND', reissueRequired: !!reply.reissueRequired };
      return { result: reply.result === 'SUCCESS' ? 'VERIFIED' : reply.result };
    };
    const rpc = vi.fn(invoke);
    const handler = new VerifyOtpHandler(
      payments,
      operations,
      uow,
      { verifyChallenge: rpc },
      fingerprints,
      transitions,
      wake,
    );
    const consumer = new VerificationEventConsumer(
      new ProcessVerificationEventHandler(
        transitions,
        uow,
        new PostgresPaymentInboxRepository(db),
        wake,
      ),
    );

    async function issuePayment(payerId: string, key: string) {
      const paymentId = randomUUID();
      const input = {
        paymentId,
        payerId,
        recipientEmail: 'admission@example.test',
        amountVnd: 1500000n,
      };
      const payment = Payment.create({
        createdAt: new Date(),
        ...input,
        id: paymentId,
        accountId: randomUUID(),
        studentId: 'SV-399',
        obligationId: randomUUID(),
        obligationVersion: 'v1',
        termsVersion: '2026-v1',
      });
      await uow.transaction(async (tx) => {
        await payments.save(payment, tx);
        await sagas.save(
          PaymentSaga.create({
            now: new Date(),
            id: paymentId,
            payload: {},
            initialStep: 'REVALIDATE',
            initialStatus: 'AWAITING_OTP',
          }),
          tx,
        );
      });
      const challenge = await new CreateChallengeHandler(issue).execute(input);
      async function sync(next: typeof challenge) {
        payment.updateOtpWindow(new Date(next.expiresAtIso), next.generation);
        await uow.transaction((tx) => payments.update(payment, tx));
      }
      await sync(challenge);
      const otp = crypto.open(
        paymentId,
        Buffer.from((await redis.hget(otpDeliveryKey(paymentId), 'encrypted_otp'))!, 'base64'),
      );
      const command = new VerifyOtpCommand({ payerId, paymentId, key, otp });
      const identity = {
        paymentId,
        payerId,
        key,
        fingerprint: fingerprints.fingerprint(paymentId, otp),
      };
      const expire = async () => {
        expect(
          (
            await db.query(
              "UPDATE payment_operations SET lease_until=clock_timestamp()-interval '1 second' WHERE payer_id=$1 AND key=$2 AND operation='VERIFY' AND status='IN_PROGRESS'",
              [payerId, key],
            )
          ).rowCount,
        ).toBe(1);
      };
      const replace = async () =>
        sync(
          await new ReissueChallengeHandler(issue).execute({ ...input, requestKey: randomUUID() }),
        );
      return {
        command,
        identity,
        expire,
        replace,
        paymentId,
        success: { paymentId, status: 'PROCESSING' },
      };
    }
    return { issuePayment, handler, rpc, invoke, wake, consumer };
  }

  async function assertState(id: string, activated: boolean, proof = activated) {
    expect((await payments.findById(id))?.status).toBe(activated ? 'PROCESSING' : 'PENDING_OTP');
    expect((await sagas.findById(id))?.status).toBe(activated ? 'RUNNING' : 'AWAITING_OTP');
    expect(
      (
        await db.query(
          "SELECT 1 FROM payment_outbox_events WHERE aggregate_id=$1 AND event_type='banking.payment.otp-verified.v1'",
          [id],
        )
      ).rowCount,
    ).toBe(Number(activated));
    expect(
      (await owner.query('SELECT 1 FROM otp_verifications WHERE payment_id=$1', [id])).rowCount,
    ).toBe(Number(proof));
    expect(
      (
        await owner.query(
          "SELECT 1 FROM otp_outbox_events WHERE payload->'payload'->>'paymentId'=$1 AND event_type='banking.verification.otp-verified.v1'",
          [id],
        )
      ).rowCount,
    ).toBe(Number(proof));
  }

  it('admits only one of two valid codes for different payments sharing one payer key', async () => {
    const { issuePayment, handler, rpc, wake } = harness();
    const payer = randomUUID(),
      key = randomUUID();
    const attempts = await Promise.all([issuePayment(payer, key), issuePayment(payer, key)]);
    const results = await Promise.all(attempts.map((a) => handler.execute(a.command)));
    expect(results.filter((r) => 'error' in r)).toEqual([conflict]);
    expect(results.filter((r) => 'status' in r)).toHaveLength(1);
    for (const [i, a] of attempts.entries()) {
      const won = 'status' in results[i]!;
      await assertState(a.paymentId, won);
      await expect(handler.execute(a.command)).resolves.toEqual(won ? a.success : conflict);
    }
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(wake.notifyRunnable).toHaveBeenCalledTimes(1);
    const operations = await db.query(
      "SELECT status,verify_claim,lease_until,response FROM payment_operations WHERE payer_id=$1 AND key=$2 AND operation='VERIFY'",
      [payer, key],
    );
    expect(operations.rows).toEqual([
      {
        status: 'COMPLETED',
        verify_claim: null,
        lease_until: null,
        response: results.find((r) => 'status' in r),
      },
    ]);
  });

  it('recovers after a lost reply and asynchronous activation without granting a different request', async () => {
    const { issuePayment, handler, rpc, invoke, consumer, wake } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    rpc.mockImplementationOnce(async (input) => {
      await invoke(input);
      throw new Error('reply lost');
    });
    await expect(handler.execute(a.command)).resolves.toEqual({ error: 'DEPENDENCY_UNAVAILABLE' });
    await assertState(a.paymentId, false, true);
    const event = await owner.query(
      "SELECT payload FROM otp_outbox_events WHERE payload->'payload'->>'paymentId'=$1 AND event_type='banking.verification.otp-verified.v1'",
      [a.paymentId],
    );
    await consumer.handleEvent(verificationEventEnvelopeSchema.parse(event.rows[0].payload));
    await assertState(a.paymentId, true);
    await expect(
      handler.execute(
        new VerifyOtpCommand({
          ...a.command.data,
          otp: a.command.data.otp === '000000' ? '111111' : '000000',
        }),
      ),
    ).resolves.toEqual(conflict);
    await expect(handler.execute(a.command)).resolves.toEqual(a.success);
    await expect(handler.execute(a.command)).resolves.toEqual(a.success);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(wake.notifyRunnable).toHaveBeenCalledTimes(1);
    await assertState(a.paymentId, true);
  });

  it('recovers a committed lockout when its event wins the race with the lost reply', async () => {
    const { issuePayment, handler, rpc, invoke, consumer, wake } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    const wrong = a.command.data.otp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 2; i++) {
      const attempt = new VerifyOtpCommand({ ...a.command.data, key: randomUUID(), otp: wrong });
      await expect(handler.execute(attempt)).resolves.toEqual({ error: 'OTP_INVALID' });
    }
    const last = new VerifyOtpCommand({ ...a.command.data, otp: wrong });
    rpc.mockImplementationOnce(async (input) => {
      await invoke(input);
      throw new Error('lost lockout');
    });
    await expect(handler.execute(last)).resolves.toEqual({ error: 'DEPENDENCY_UNAVAILABLE' });
    const event = await owner.query(
      "SELECT payload FROM otp_outbox_events WHERE payload->'payload'->>'paymentId'=$1 AND event_type='banking.verification.otp-failed.v1'",
      [a.paymentId],
    );
    expect(event.rowCount).toBe(1);
    await consumer.handleEvent(verificationEventEnvelopeSchema.parse(event.rows[0].payload));
    await expect(handler.execute(last)).resolves.toEqual({ error: 'OTP_ATTEMPTS_EXCEEDED' });
    await expect(handler.execute(last)).resolves.toEqual({ error: 'OTP_ATTEMPTS_EXCEEDED' });
    expect(rpc).toHaveBeenCalledTimes(4);
    expect((await payments.findById(a.paymentId))?.failureCode).toBe('OTP_ATTEMPTS_EXCEEDED');
    expect((await sagas.findById(a.paymentId))?.status).toBe('FAILED');
    expect(
      (
        await db.query(
          "SELECT 1 FROM payment_outbox_events WHERE aggregate_id=$1 AND event_type='banking.payment.failed.v1'",
          [a.paymentId],
        )
      ).rowCount,
    ).toBe(1);
    expect(wake.notifyRunnable).not.toHaveBeenCalled();
  });

  it('rolls back a superseded worker even when it reaches the outbox first', async () => {
    const { issuePayment, handler, rpc, invoke, wake } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let committed!: () => void;
    const proof = new Promise<void>((resolve) => {
      committed = resolve;
    });
    rpc.mockImplementationOnce(async (input) => {
      const result = await invoke(input);
      committed();
      await paused;
      return result;
    });
    const stale = handler.execute(a.command);
    await proof;
    await expect(handler.execute(a.command)).resolves.toEqual(conflict);
    await a.expire();
    const successor = await operations.admit(a.identity, 1, true);
    expect(successor.kind).toBe('ACQUIRED');
    resume();
    await expect(stale).resolves.toEqual(conflict);
    expect(wake.notifyRunnable).not.toHaveBeenCalled();
    await assertState(a.paymentId, false, true);
    await expect(handler.execute(a.command)).resolves.toEqual(conflict);
    await a.expire();
    await expect(handler.execute(a.command)).resolves.toEqual(a.success);
    await assertState(a.paymentId, true);
    expect(wake.notifyRunnable).toHaveBeenCalledTimes(1);
  });

  it('prevents a late error from releasing a new claim and fails closed at lease expiry', async () => {
    const { issuePayment, handler, rpc } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    const first = await operations.admit(a.identity, 1, true);
    if (first.kind !== 'ACQUIRED') throw new Error('Expected admission');
    await a.expire();
    const next = await operations.admit(a.identity, 1, true);
    if (next.kind !== 'ACQUIRED') throw new Error('Expected takeover');
    expect(next.token).not.toBe(first.token);
    await operations.relinquish(a.identity, first.token);
    await expect(handler.execute(a.command)).resolves.toEqual(conflict);
    expect(rpc).not.toHaveBeenCalled();
    await a.expire();
    await expect(
      uow.transaction((tx) =>
        operations.complete(a.identity, next.token, { error: 'OTP_INVALID' }, tx),
      ),
    ).rejects.toThrow('expired or superseded');
    await assertState(a.paymentId, false);
    await expect(handler.execute(a.command)).resolves.toEqual(a.success);
    await assertState(a.paymentId, true);
  });

  it('reads a legacy completed operation without a claim, generation or payment link', async () => {
    const { issuePayment, handler, rpc } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    const { payerId, key, fingerprint } = a.identity;
    await db.query(
      `INSERT INTO payment_operations (payer_id,operation,key,fingerprint,response)
 VALUES ($1,'VERIFY',$2,$3,$4)`,
      [payerId, key, fingerprint, JSON.stringify({ error: 'OTP_INVALID' })],
    );
    await expect(handler.execute(a.command)).resolves.toEqual({ error: 'OTP_INVALID' });
    expect(rpc).not.toHaveBeenCalled();
    await assertState(a.paymentId, false);
  });

  it('keeps the admitted generation through a crash before RPC and reissue', async () => {
    const { issuePayment, handler, rpc } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    const first = await operations.admit(a.identity, 1, true);
    if (first.kind !== 'ACQUIRED') throw new Error('Expected admission');
    await a.replace();
    await a.expire();
    await expect(handler.execute(a.command)).resolves.toEqual({ error: 'OTP_INVALID' });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ generation: 1 }));
    expect(await redis.hget(otpChallengeKey(a.paymentId), 'failed_attempts')).toBe('0');
    await assertState(a.paymentId, false);
  });

  it('replays an invalid answer across loss of the reply without charging a second attempt', async () => {
    const { issuePayment, handler, rpc, invoke } = harness();
    const a = await issuePayment(randomUUID(), randomUUID());
    const bad = new VerifyOtpCommand({
      ...a.command.data,
      otp: a.command.data.otp === '000000' ? '111111' : '000000',
    });
    rpc.mockImplementationOnce(async (input) => {
      await invoke(input);
      throw new Error('reply lost');
    });
    await expect(handler.execute(bad)).resolves.toEqual({ error: 'DEPENDENCY_UNAVAILABLE' });
    await expect(handler.execute(a.command)).resolves.toEqual(conflict);
    for (let i = 0; i < 2; i++)
      await expect(handler.execute(bad)).resolves.toEqual({ error: 'OTP_INVALID' });
    expect(await redis.hget(otpChallengeKey(a.paymentId), 'failed_attempts')).toBe('1');
    await assertState(a.paymentId, false);
  });
});
