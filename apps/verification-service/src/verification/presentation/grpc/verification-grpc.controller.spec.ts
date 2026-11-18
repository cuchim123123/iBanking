import { describe, it, expect } from 'vitest';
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
import { ClaimOtpDeliveryHandler } from '../../application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from '../../application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from '../../application/commands/verify-challenge.handler';
import { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import type { OtpChallengeRepositoryPort } from '../../application/ports/otp-challenge.repository.port';
import type {
  OtpDeliveryPayloadPort,
  StoredDeliveryPayload,
} from '../../application/ports/otp-delivery-payload.port';
import type {
  OtpOutboxPort,
  OtpEmailRequestedEvent,
} from '../../application/ports/otp-outbox.port';
import type { VerificationUnitOfWorkPort } from '../../application/ports/verification-unit-of-work.port';
import { VerificationGrpcController } from './verification-grpc.controller';

describe('VerificationGrpcController', () => {
  const otpKey = 'test-secret-key-32-bytes-long-super-safe';

  it('coordinates challenge creation, delivery claiming, and verification via gRPC signatures', async () => {
    let savedChallenge: OtpChallenge | null = null;
    let publishedEvent: OtpEmailRequestedEvent | null = null;
    let recordedVerification: { paymentId: string; result: string } | null = null;
    let savedPayload: StoredDeliveryPayload | null = null;

    const mockRepo: OtpChallengeRepositoryPort = {
      findByPaymentId: async () => savedChallenge,
      save: async (challenge) => {
        savedChallenge = challenge;
      },
      recordVerification: async (paymentId, _hash, result) => {
        recordedVerification = { paymentId, result };
      },
      getVerification: async () => null,
    };

    const mockOutbox: OtpOutboxPort = {
      publishOtpEmailRequested: async (event) => {
        publishedEvent = event;
      },
    };

    const mockPayloads: OtpDeliveryPayloadPort = {
      saveDeliveryPayload: async (_paymentId, recipientEmail, encryptedOtp, expiresAt) => {
        savedPayload = { recipientEmail, encryptedOtp, expiresAt };
      },
      claimDeliveryPayload: async () => savedPayload,
    };

    const mockUow: VerificationUnitOfWorkPort = {
      execute: async (fn) => fn({ otpRepo: mockRepo, outbox: mockOutbox, payloads: mockPayloads }),
    };

    const createHandler = new CreateChallengeHandler(mockUow);
    const verifyHandler = new VerifyChallengeHandler(mockUow);
    const claimHandler = new ClaimOtpDeliveryHandler(mockUow);
    const controller = new VerificationGrpcController(
      createHandler,
      verifyHandler,
      claimHandler,
      otpKey,
    );

    // 1. Create Challenge via gRPC Call
    const createCall = {
      request: {
        payment_id: 'pay-789',
        payer_id: 'payer-123',
        recipient_email: 'student@example.com',
        amount_vnd: '1500000',
      },
    } as unknown as grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>;

    const createResponse = await new Promise<CreateChallengeResponse>((resolve, reject) => {
      controller.createChallenge(createCall, (err, res) => {
        if (err) reject(err);
        else if (res) resolve(res);
        else reject(new Error('No response returned'));
      });
    });

    expect(createResponse.challenge_id).toBeDefined();
    expect(createResponse.ttl_seconds).toBe(300);
    expect(publishedEvent).not.toBeNull();

    // 2. Claim OTP Delivery via gRPC Call
    const claimCall = {
      request: {
        payment_id: 'pay-789',
      },
    } as unknown as grpc.ServerUnaryCall<ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse>;

    const claimResponse = await new Promise<ClaimOtpDeliveryResponse>((resolve, reject) => {
      controller.claimOtpDelivery(claimCall, (err, res) => {
        if (err) reject(err);
        else if (res) resolve(res);
        else reject(new Error('No response returned'));
      });
    });

    expect(claimResponse.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(claimResponse.otp_code).toMatch(/^\d{6}$/);
    expect(claimResponse.recipient_email).toBe('student@example.com');
    const generatedCode = claimResponse.otp_code;

    // 3. Verify Challenge with valid code
    const verifyCallValid = {
      request: {
        payment_id: 'pay-789',
        otp_code: generatedCode,
      },
    } as unknown as grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>;

    const verifyResponseValid = await new Promise<VerifyChallengeResponse>((resolve, reject) => {
      controller.verifyChallenge(verifyCallValid, (err, res) => {
        if (err) reject(err);
        else if (res) resolve(res);
        else reject(new Error('No response returned'));
      });
    });

    expect(verifyResponseValid.result).toBe(VerifyChallengeResult.SUCCESS);
    expect(recordedVerification).toEqual({
      paymentId: 'pay-789',
      result: String(VerifyChallengeResult.SUCCESS),
    });
  });

  it('returns INVALID_CODE when wrong OTP code is provided', async () => {
    let savedChallenge: OtpChallenge | null = null;
    let savedPayload: StoredDeliveryPayload | null = null;
    const mockRepo: OtpChallengeRepositoryPort = {
      findByPaymentId: async () => savedChallenge,
      save: async (challenge) => {
        savedChallenge = challenge;
      },
      recordVerification: async () => {},
      getVerification: async () => null,
    };
    const mockPayloads: OtpDeliveryPayloadPort = {
      saveDeliveryPayload: async (_paymentId, recipientEmail, encryptedOtp, expiresAt) => {
        savedPayload = { recipientEmail, encryptedOtp, expiresAt };
      },
      claimDeliveryPayload: async () => savedPayload,
    };
    const mockUow: VerificationUnitOfWorkPort = {
      execute: async (fn) =>
        fn({
          otpRepo: mockRepo,
          outbox: { publishOtpEmailRequested: async () => {} },
          payloads: mockPayloads,
        }),
    };

    const createHandler = new CreateChallengeHandler(mockUow);
    const verifyHandler = new VerifyChallengeHandler(mockUow);
    const claimHandler = new ClaimOtpDeliveryHandler(mockUow);
    const controller = new VerificationGrpcController(
      createHandler,
      verifyHandler,
      claimHandler,
      otpKey,
    );

    // Create challenge
    const createCall = {
      request: {
        payment_id: 'pay-999',
        payer_id: 'payer-999',
        recipient_email: 'student@example.com',
        amount_vnd: '500000',
      },
    } as unknown as grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>;

    await new Promise<CreateChallengeResponse>((resolve, reject) => {
      controller.createChallenge(createCall, (err, res) => {
        if (err) reject(err);
        else if (res) resolve(res);
        else reject(new Error('No response returned'));
      });
    });

    // Verify with invalid code
    const verifyCall = {
      request: {
        payment_id: 'pay-999',
        otp_code: '000000', // Invalid
      },
    } as unknown as grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>;

    const verifyResponse = await new Promise<VerifyChallengeResponse>((resolve, reject) => {
      controller.verifyChallenge(verifyCall, (err, res) => {
        if (err) reject(err);
        else if (res) resolve(res);
        else reject(new Error('No response returned'));
      });
    });

    expect(verifyResponse.result).toBe(VerifyChallengeResult.INVALID_CODE);
    expect(verifyResponse.remaining_attempts).toBe(2);
  });
});
