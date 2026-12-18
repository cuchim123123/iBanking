import { otpUow } from '../../../../test/otp-harness';
import { OtpChallengeIssuance } from '../../application/commands/shared/otp-challenge-issuance';
import { ReissueChallengeHandler } from '../../application/commands/reissue-challenge/reissue-challenge.handler';
import { NodeOtpCryptography } from '../../infrastructure/crypto/node-otp-cryptography.adapter';
import { describe, expect, it } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import {
  ClaimOtpDeliveryResult,
  VerifyChallengeResult,
  type ClaimOtpDeliveryRequest,
  type ClaimOtpDeliveryResponse,
  type CreateChallengeRequest,
  type CreateChallengeResponse,
  type VerifyChallengeRequest,
  type VerifyChallengeResponse,
} from '@ibanking/contracts';
import { ClaimOtpDeliveryHandler } from '../../application/commands/claim-otp-delivery/claim-otp-delivery.handler';
import { CreateChallengeHandler } from '../../application/commands/create-challenge/create-challenge.handler';
import { VerifyChallengeHandler } from '../../application/commands/verify-challenge/verify-challenge.handler';
import {
  ChallengeStoreUnavailableError,
  type OtpChallengeStorePort,
} from '../../application/ports/otp-challenge-store.port';
import type {
  OtpVerificationEvidencePort,
  OtpVerificationRecord,
} from '../../application/ports/otp-verification-evidence.port';
import { VerificationGrpcController } from './verification-grpc.controller';

function makeInMemoryHarness() {
  const activeChallenges = new Map<
    string,
    {
      challengeId: string;
      paymentId: string;
      payerId: string;
      expiresAt: Date;
      ttlSeconds: number;
      outboxPending: boolean;
      generation: number;
      fingerprintHex: string;
      recipientEmail: string;
      encryptedOtpB64: string;
      failedAttempts: number;
    }
  >();
  const evidence = new Map<string, OtpVerificationRecord>();
  const outboxEvents: unknown[] = [];

  const store: OtpChallengeStorePort = {
    async findActiveByPaymentId(paymentId) {
      return activeChallenges.get(paymentId) ?? null;
    },
    async tryCreateActiveChallenge(input) {
      const prev = activeChallenges.get(input.paymentId);
      if (prev && !input.forceReissue && prev.expiresAt.getTime() > Date.now()) {
        return { kind: 'ALREADY_ACTIVE', challenge: prev };
      }
      const nextGen = input.generation ?? (prev ? prev.generation + 1 : (input.minGeneration ?? 1));
      const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);
      activeChallenges.set(input.paymentId, {
        challengeId: input.challengeId,
        paymentId: input.paymentId,
        payerId: input.payerId,
        expiresAt,
        ttlSeconds: input.ttlSeconds,
        outboxPending: true,
        generation: nextGen,
        fingerprintHex: input.fingerprintHex,
        recipientEmail: input.recipientEmail,
        encryptedOtpB64: input.encryptedOtpBase64,
        failedAttempts: 0,
      });
      return { kind: 'CREATED', generation: nextGen, expiresAt, ttlSeconds: input.ttlSeconds };
    },
    async markOutboxPublished(paymentId, challengeId) {
      const c = activeChallenges.get(paymentId);
      if (c && c.challengeId === challengeId) c.outboxPending = false;
    },
    async abortUnpublishedChallenge(paymentId) {
      activeChallenges.delete(paymentId);
    },
    async claimDeliveryPayload(input) {
      const c = activeChallenges.get(input.paymentId);
      if (!c) return { kind: 'NOT_FOUND' };
      return {
        kind: 'CLAIMED',
        challengeId: c.challengeId,
        recipientEmail: c.recipientEmail,
        encryptedOtp: Buffer.from(c.encryptedOtpB64, 'base64'),
        expiresAt: c.expiresAt,
      };
    },
    async evaluateAndLockAttempt(input) {
      const c = activeChallenges.get(input.paymentId);
      if (!c) return { kind: 'MISSING' };
      if (c.fingerprintHex === input.candidateFingerprintHex) {
        return {
          kind: 'COMMIT_VERIFIED',
          challengeId: c.challengeId,
          generation: c.generation,
          payerId: c.payerId,
          fingerprintHex: c.fingerprintHex,
          expiresAt: c.expiresAt,
        };
      }
      c.failedAttempts += 1;
      if (c.failedAttempts >= input.maxAttempts) {
        return {
          kind: 'COMMIT_LOCKED',
          challengeId: c.challengeId,
          generation: c.generation,
          payerId: c.payerId,
          fingerprintHex: c.fingerprintHex,
          expiresAt: c.expiresAt,
        };
      }
      return {
        kind: 'INVALID',
        payerId: c.payerId,
        remainingAttempts: input.maxAttempts - c.failedAttempts,
      };
    },
    async finalizeChallenge(paymentId, challengeId) {
      if (activeChallenges.get(paymentId)?.challengeId === challengeId) {
        activeChallenges.delete(paymentId);
      }
    },
  };

  const evidenceRepo: OtpVerificationEvidencePort = {
    async findByPaymentId(paymentId) {
      return evidence.get(paymentId) ?? null;
    },
    async recordVerified(input) {
      const existing = evidence.get(input.paymentId);
      if (existing) return { inserted: false, record: existing };
      const rec: OtpVerificationRecord = {
        paymentId: input.paymentId,
        status: 'CONSUMED',
        codeHash: input.codeHash,
        result: input.result ?? '1',
        verifyIdempotencyKey: input.verifyIdempotencyKey ?? null,
        challenge: input.challenge,
        verifiedAt: new Date(),
      };
      evidence.set(input.paymentId, rec);
      return { inserted: true, record: rec };
    },
    async recordLocked(paymentId, result, challenge) {
      const existing = evidence.get(paymentId);
      if (existing) return { inserted: false, record: existing };
      const rec: OtpVerificationRecord = {
        paymentId,
        status: 'LOCKED',
        codeHash: Buffer.alloc(0),
        result,
        verifyIdempotencyKey: null,
        challenge,
        verifiedAt: new Date(),
      };
      evidence.set(paymentId, rec);
      return { inserted: true, record: rec };
    },
  };

  const uow = otpUow(evidenceRepo, {
    publishOtpEmailRequested: async (e) => {
      outboxEvents.push(e);
    },
    publishOtpVerified: async (e) => {
      outboxEvents.push(e);
    },
    publishOtpFailed: async (e) => {
      outboxEvents.push(e);
    },
  });

  return { store, evidenceRepo, uow, evidence, outboxEvents };
}

describe('VerificationGrpcController', () => {
  const otpKey = 'test-secret-key-32-bytes-long-super-safe';

  it('coordinates challenge creation, reissue, delivery claiming, and verification via gRPC', async () => {
    const { store, uow, evidence, outboxEvents } = makeInMemoryHarness();
    const controller = new VerificationGrpcController(
      new CreateChallengeHandler(
        new OtpChallengeIssuance(store, uow, new NodeOtpCryptography(otpKey), 300),
      ),
      new ReissueChallengeHandler(
        new OtpChallengeIssuance(store, uow, new NodeOtpCryptography(otpKey), 300),
      ),
      new VerifyChallengeHandler(store, uow, new NodeOtpCryptography(otpKey), 3),
      new ClaimOtpDeliveryHandler(store, uow, new NodeOtpCryptography(otpKey)),
    );

    const createResponse = await new Promise<CreateChallengeResponse>((resolve, reject) => {
      controller.createChallenge(
        {
          request: {
            payment_id: 'pay-789',
            payer_id: 'payer-123',
            recipient_email: 'student@example.com',
            amount_vnd: '1500000',
          },
        } as unknown as grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
        (err, res) => (err ? reject(err) : resolve(res!)),
      );
    });

    expect(createResponse.challenge_id).toBeDefined();
    expect(createResponse.ttl_seconds).toBe(300);
    expect(createResponse.generation).toBe(1);
    expect(outboxEvents).toHaveLength(1);

    const reissueResponse = await new Promise<CreateChallengeResponse>((resolve, reject) => {
      controller.reissueChallenge(
        {
          request: {
            payment_id: 'pay-789',
            payer_id: 'payer-123',
            recipient_email: 'student@example.com',
            amount_vnd: '1500000',
          },
        } as unknown as grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
        (err, res) => (err ? reject(err) : resolve(res!)),
      );
    });
    expect(reissueResponse.challenge_id).not.toBe(createResponse.challenge_id);
    expect(reissueResponse.generation).toBe(2);

    const claimResponse = await new Promise<ClaimOtpDeliveryResponse>((resolve, reject) => {
      controller.claimOtpDelivery(
        {
          request: {
            payment_id: 'pay-789',
            expected_challenge_id: reissueResponse.challenge_id,
          },
        } as unknown as grpc.ServerUnaryCall<ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse>,
        (err, res) => (err ? reject(err) : resolve(res!)),
      );
    });
    expect(claimResponse.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(claimResponse.otp_code).toMatch(/^\d{6}$/);

    const verifyResponse = await new Promise<VerifyChallengeResponse>((resolve, reject) => {
      controller.verifyChallenge(
        {
          request: {
            payment_id: 'pay-789',
            otp_code: claimResponse.otp_code,
          },
        } as unknown as grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
        (err, res) => (err ? reject(err) : resolve(res!)),
      );
    });
    expect(verifyResponse.result).toBe(VerifyChallengeResult.SUCCESS);
    expect(evidence.get('pay-789')?.status).toBe('CONSUMED');
  });

  it('returns INVALID_CODE when wrong OTP code is provided', async () => {
    const { store, uow } = makeInMemoryHarness();
    const controller = new VerificationGrpcController(
      new CreateChallengeHandler(
        new OtpChallengeIssuance(store, uow, new NodeOtpCryptography(otpKey), 300),
      ),
      new ReissueChallengeHandler(
        new OtpChallengeIssuance(store, uow, new NodeOtpCryptography(otpKey), 300),
      ),
      new VerifyChallengeHandler(store, uow, new NodeOtpCryptography(otpKey), 3),
      new ClaimOtpDeliveryHandler(store, uow, new NodeOtpCryptography(otpKey)),
    );

    await new Promise<CreateChallengeResponse>((resolve, reject) => {
      controller.createChallenge(
        {
          request: {
            payment_id: 'pay-999',
            payer_id: 'payer-999',
            recipient_email: 'student@example.com',
            amount_vnd: '500000',
          },
        } as unknown as grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
        (err, res) => (err ? reject(err) : resolve(res!)),
      );
    });

    const verifyResponse = await new Promise<VerifyChallengeResponse>((resolve, reject) => {
      controller.verifyChallenge(
        {
          request: {
            payment_id: 'pay-999',
            otp_code: '000000',
          },
        } as unknown as grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
        (err, res) => (err ? reject(err) : resolve(res!)),
      );
    });

    expect(verifyResponse.result).toBe(VerifyChallengeResult.INVALID_CODE);
    expect(verifyResponse.remaining_attempts).toBe(2);
  });

  it('maps ChallengeStoreUnavailableError to gRPC UNAVAILABLE without leaking internal Redis errors', async () => {
    const failingStore: OtpChallengeStorePort = {
      findActiveByPaymentId: async () => {
        throw new ChallengeStoreUnavailableError('Redis down');
      },
      tryCreateActiveChallenge: async () => {
        throw new ChallengeStoreUnavailableError('Redis down');
      },
      markOutboxPublished: async () => {},
      abortUnpublishedChallenge: async () => {},
      claimDeliveryPayload: async () => {
        throw new ChallengeStoreUnavailableError('Redis down');
      },
      evaluateAndLockAttempt: async () => {
        throw new ChallengeStoreUnavailableError('Redis down');
      },
      finalizeChallenge: async () => {},
    };
    const { uow } = makeInMemoryHarness();
    await uow.execute('pay-down-1', ({ head }) =>
      head.save({ challengeId: 'active', generation: 1, expiresAt: new Date(Date.now() + 60_000) }),
    );
    const issuance = new OtpChallengeIssuance(failingStore, uow, new NodeOtpCryptography(otpKey));
    const controller = new VerificationGrpcController(
      new CreateChallengeHandler(issuance),
      new ReissueChallengeHandler(issuance),
      new VerifyChallengeHandler(failingStore, uow, new NodeOtpCryptography(otpKey), 3),
      new ClaimOtpDeliveryHandler(failingStore, uow, new NodeOtpCryptography(otpKey)),
    );

    const err = await new Promise<grpc.ServiceError>((resolve) => {
      controller.verifyChallenge(
        {
          request: {
            payment_id: 'pay-down-1',
            otp_code: '123456',
          },
        } as unknown as grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
        (e) => resolve(e as grpc.ServiceError),
      );
    });
    expect(err.code).toBe(grpc.status.UNAVAILABLE);
  });
});
