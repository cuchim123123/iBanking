import { describe, it, expect } from 'vitest';
import { CreateChallengeHandler } from './create-challenge.handler';
import type { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import type { OtpChallengeRepositoryPort } from '../ports/otp-challenge.repository.port';
import type { OtpDeliveryPayloadPort } from '../ports/otp-delivery-payload.port';
import type { OtpOutboxPort, OtpEmailRequestedEvent } from '../ports/otp-outbox.port';
import type { VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

describe('CreateChallengeHandler', () => {
  it('creates active challenge, saves delivery payload, and publishes outbox event within unit of work', async () => {
    let savedChallenge: OtpChallenge | null = null;
    let publishedEvent: OtpEmailRequestedEvent | null = null;
    let savedPayload: { recipientEmail: string; encryptedOtp: Buffer; expiresAt: Date } | null =
      null;

    const mockRepo: OtpChallengeRepositoryPort = {
      findByPaymentId: async () => null,
      save: async (challenge) => {
        savedChallenge = challenge;
      },
      recordVerification: async () => {},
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

    const handler = new CreateChallengeHandler(mockUow);
    const result = await handler.execute({
      paymentId: 'pay-123',
      payerId: 'payer-456',
      recipientEmail: 'payer@example.com',
      amountVnd: 2000000n,
      otpKey: 'super-secret-key-32-chars-long-minimum',
    });

    expect(result.challengeId).toBeDefined();
    expect(result.ttlSeconds).toBe(300);
    expect(savedChallenge).not.toBeNull();
    const challenge = savedChallenge as unknown as OtpChallenge;
    expect(challenge.paymentId).toBe('pay-123');
    expect(challenge.status).toBe('ACTIVE');

    expect(savedPayload).not.toBeNull();
    const payload = savedPayload as unknown as {
      recipientEmail: string;
      encryptedOtp: Buffer;
      expiresAt: Date;
    };
    expect(payload.recipientEmail).toBe('payer@example.com');
    expect(payload.encryptedOtp).toBeDefined();

    expect(publishedEvent).not.toBeNull();
    const event = publishedEvent as unknown as OtpEmailRequestedEvent;
    expect(event.recipientEmail).toBe('payer@example.com');
    expect(event.paymentId).toBe('pay-123');
  });
});
