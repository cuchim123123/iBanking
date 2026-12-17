import { describe, expect, it, vi } from 'vitest';
import { type EmailRequestEvent } from '@ibanking/contracts';
import { EmailDelivery } from '../../../domain/entities/email-delivery.entity';
import type { EmailDeliveryRepositoryPort } from '../../ports/email-delivery.repository.port';
import type { MailSenderPort } from '../../ports/mail-sender.port';
import type { NotificationUnitOfWorkPort } from '../../ports/notification-unit-of-work.port';
import type { VerificationClientPort } from '../../ports/verification-client.port';
import { ProcessEmailJobHandler } from './process-email-job.handler';

describe('ProcessEmailJobHandler', () => {
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const payerId = '22222222-2222-4222-8222-222222222222';
  const recipientEmail = 'payer@example.com';

  const otpEvent: EmailRequestEvent = {
    eventId: '33333333-3333-4333-8333-333333333333',
    schemaVersion: 1,
    aggregateType: 'EmailJob',
    aggregateId: paymentId,
    aggregateVersion: 1,
    payerId,
    payerSeq: '1',
    occurredAtUs: '2026-11-18T00:00:00.000000Z',
    eventType: 'banking.email.otp-requested.v1',
    payload: {
      kind: 'OTP_EMAIL',
      paymentId,
      payerId,
      recipientEmail,
      expiresAt: '2026-11-18T00:05:00.000000Z',
    },
  };

  const receiptEvent: EmailRequestEvent = {
    eventId: '44444444-4444-4444-8444-444444444444',
    schemaVersion: 1,
    aggregateType: 'EmailJob',
    aggregateId: paymentId,
    aggregateVersion: 2,
    payerId,
    payerSeq: '2',
    occurredAtUs: '2026-11-18T00:01:00.000000Z',
    eventType: 'banking.email.receipt-requested.v1',
    payload: {
      kind: 'RECEIPT_EMAIL',
      paymentId,
      payerId,
      recipientEmail,
      amountVnd: '1000000',
      completedAt: '2026-11-18T00:01:00.000000Z',
    },
  };

  it('delivers OTP email successfully when verification challenge is active', async () => {
    let savedDelivery: EmailDelivery | undefined;
    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async () => savedDelivery ?? null),
      save: vi.fn(async (d: EmailDelivery) => {
        savedDelivery = d;
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: { publishDeliveryRecorded: vi.fn(), publishFailureAction: vi.fn() },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn().mockResolvedValue('ACCEPTED_BY_SMTP'),
      sendReceipt: vi.fn().mockResolvedValue('ACCEPTED_BY_SMTP'),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn().mockResolvedValue({
        kind: 'READY',
        otpCode: '654321',
        recipientEmail: recipientEmail,
      }),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);
    const outcome = await handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 3 });

    expect(outcome).toEqual({ outcome: 'SENT' });
    expect(mockMail.sendOtp).toHaveBeenCalledWith(recipientEmail, '654321');
    expect(savedDelivery?.status).toBe('ACCEPTED_BY_SMTP');
  });

  it('skips expired OTP challenge without sending email', async () => {
    let savedDelivery: EmailDelivery | undefined;
    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async () => savedDelivery ?? null),
      save: vi.fn(async (d: EmailDelivery) => {
        savedDelivery = d;
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: { publishDeliveryRecorded: vi.fn(), publishFailureAction: vi.fn() },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn(),
      sendReceipt: vi.fn(),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn().mockResolvedValue({
        kind: 'INACTIVE',
      }),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);
    const outcome = await handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 3 });

    expect(outcome).toEqual({ outcome: 'SKIPPED', reason: 'INACTIVE_OR_EXPIRED' });
    expect(mockMail.sendOtp).not.toHaveBeenCalled();
    expect(savedDelivery?.status).toBe('SKIPPED_EXPIRED');
  });

  it('retries when SMTP returns non-accepted and attempt < maxAttempts', async () => {
    let savedDelivery: EmailDelivery | undefined;
    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async () => savedDelivery ?? null),
      save: vi.fn(async (d: EmailDelivery) => {
        savedDelivery = d;
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: { publishDeliveryRecorded: vi.fn(), publishFailureAction: vi.fn() },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn().mockResolvedValue('FAILED'),
      sendReceipt: vi.fn(),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn().mockResolvedValue({
        kind: 'READY',
        otpCode: '123456',
        recipientEmail: recipientEmail,
      }),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);
    const outcome = await handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 3 });

    expect(outcome).toEqual({
      outcome: 'RETRY',

      reason: 'OTP SMTP delivery returned FAILED',
    });
    expect(savedDelivery?.status).toBe('FAILED');
  });

  it('routes to DLQ when maxAttempts is reached', async () => {
    let savedDelivery: EmailDelivery | undefined;
    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async () => savedDelivery ?? null),
      save: vi.fn(async (d: EmailDelivery) => {
        savedDelivery = d;
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: { publishDeliveryRecorded: vi.fn(), publishFailureAction: vi.fn() },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn().mockResolvedValue('UNKNOWN'),
      sendReceipt: vi.fn(),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn().mockResolvedValue({
        kind: 'READY',
        otpCode: '123456',
        recipientEmail: recipientEmail,
      }),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);
    const outcome = await handler.execute({ event: otpEvent, attempt: 3, maxAttempts: 3 });

    expect(outcome).toEqual({
      outcome: 'DLQ',
      reason: 'OTP SMTP delivery returned UNKNOWN',
    });
    expect(savedDelivery?.status).toBe('DLQ');
  });

  it('returns ALREADY_HANDLED if delivery is already terminal', async () => {
    const now = new Date();
    const existing = EmailDelivery.create('OTP_EMAIL', paymentId, recipientEmail, now);
    existing.claim(1, now, 30_000);
    existing.complete(1, now, { kind: 'sent' }, false);

    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn().mockResolvedValue(existing),
      save: vi.fn(),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: { publishDeliveryRecorded: vi.fn(), publishFailureAction: vi.fn() },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn(),
      sendReceipt: vi.fn(),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn(),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);
    const outcome = await handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 3 });

    expect(outcome).toEqual({ outcome: 'ALREADY_HANDLED' });
    expect(mockMail.sendOtp).not.toHaveBeenCalled();
  });

  it('delivers Receipt email successfully', async () => {
    let savedDelivery: EmailDelivery | undefined;
    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async () => savedDelivery ?? null),
      save: vi.fn(async (d: EmailDelivery) => {
        savedDelivery = d;
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: { publishDeliveryRecorded: vi.fn(), publishFailureAction: vi.fn() },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn(),
      sendReceipt: vi.fn().mockResolvedValue('ACCEPTED_BY_SMTP'),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn(),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);
    const outcome = await handler.execute({ event: receiptEvent, attempt: 1, maxAttempts: 3 });

    expect(outcome).toEqual({ outcome: 'SENT' });
    expect(mockMail.sendReceipt).toHaveBeenCalledWith(recipientEmail, paymentId, '1000000');
    expect(savedDelivery?.status).toBe('ACCEPTED_BY_SMTP');
  });

  it('records ambiguous UNKNOWN SMTP errors without assuming delivery and succeeds on retry reclaim', async () => {
    let savedDelivery: EmailDelivery | null = null;
    const getSaved = () => savedDelivery;
    const publishedStatuses: string[] = [];
    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async () => savedDelivery),
      save: vi.fn(async (d: EmailDelivery) => {
        savedDelivery = d;
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: {
            publishFailureAction: vi.fn(),
            publishDeliveryRecorded: vi.fn(async (e) => {
              publishedStatuses.push(e.status);
            }),
          },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi
        .fn()
        .mockRejectedValueOnce(new Error('ETIMEDOUT after DATA'))
        .mockResolvedValueOnce('ACCEPTED_BY_SMTP'),
      sendReceipt: vi.fn(),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi
        .fn()
        .mockResolvedValueOnce({
          kind: 'READY',
          otpCode: '654321',
          recipientEmail: recipientEmail,
        })
        .mockResolvedValueOnce({
          kind: 'READY',
          otpCode: '654321',
          recipientEmail: recipientEmail,
        }),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);

    // Attempt 1: SMTP timeout throws -> ambiguous UNKNOWN, non-terminal RETRY scheduled
    const attempt1 = await handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 3 });
    expect(attempt1).toEqual({
      outcome: 'RETRY',

      reason: 'OTP SMTP error: ETIMEDOUT after DATA',
    });
    expect(getSaved()?.status).toBe('UNKNOWN');
    expect(publishedStatuses).toEqual(['UNKNOWN']);

    // Attempt 2: Reclaims OTP after lease expiry and completes ACCEPTED_BY_SMTP
    const attempt2 = await handler.execute({ event: otpEvent, attempt: 2, maxAttempts: 3 });
    expect(attempt2).toEqual({ outcome: 'SENT' });
    expect(getSaved()?.status).toBe('ACCEPTED_BY_SMTP');
    expect(publishedStatuses).toEqual(['UNKNOWN', 'ACCEPTED_BY_SMTP']);
  });

  it('keeps OTP projection versions tied to the challenge and logical retry across lease takeovers', async () => {
    const reissueChallengeId = '55555555-5555-4555-8555-555555555555';
    const deliveriesByKey = new Map<string, EmailDelivery>();
    const publishedVersions: number[] = [];

    const mockRepo: EmailDeliveryRepositoryPort = {
      findByDedupeKey: vi.fn(async (key) => deliveriesByKey.get(key) ?? null),
      save: vi.fn(async (d) => {
        deliveriesByKey.set(d.dedupeKey, d);
      }),
    };

    const mockUow: NotificationUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          deliveries: mockRepo,
          now: async () => new Date(),
          outbox: {
            publishFailureAction: vi.fn(),
            publishDeliveryRecorded: vi.fn(async (e) => {
              publishedVersions.push(e.deliveryVersion);
            }),
          },
        }),
      ),
    };

    const mockMail: MailSenderPort = {
      sendOtp: vi.fn().mockResolvedValue('ACCEPTED_BY_SMTP'),
      sendReceipt: vi.fn(),
    };

    const mockVerification: VerificationClientPort = {
      claimOtpDelivery: vi.fn().mockResolvedValue({
        kind: 'READY',
        otpCode: '654321',
        recipientEmail: recipientEmail,
      }),
    };

    const handler = new ProcessEmailJobHandler(mockUow, mockMail, mockVerification);

    const dedupeKey = `OTP_EMAIL:${paymentId}`;
    const expired = new Date('2026-11-18T00:00:00Z');
    deliveriesByKey.set(
      dedupeKey,
      EmailDelivery.reconstitute({
        dedupeKey,
        kind: 'OTP_EMAIL',
        paymentId,
        recipientEmail,
        status: 'IN_PROGRESS',
        attempts: 12,
        jobAttempt: 1,
        leaseUntil: expired,
        lastError: null,
        updatedAt: expired,
      }),
    );

    // Generation 1 email is accepted first
    const gen1 = await handler.execute({ event: otpEvent, attempt: 1, maxAttempts: 3 });
    expect(gen1).toEqual({ outcome: 'SENT' });
    expect(deliveriesByKey.get(dedupeKey)?.attempts).toBe(13);

    // Generation 2 reissued email with aggregateVersion=2 and challengeId
    const reissuedEvent: EmailRequestEvent = {
      ...otpEvent,
      eventId: '66666666-6666-4666-8666-666666666666',
      aggregateVersion: 2,
      payload: {
        ...otpEvent.payload,
        challengeId: reissueChallengeId,
        expiresAt: '2026-11-18T00:10:00.000000Z',
      },
    };
    const gen2 = await handler.execute({ event: reissuedEvent, attempt: 1, maxAttempts: 3 });
    expect(gen2).toEqual({ outcome: 'SENT' });
    expect(mockVerification.claimOtpDelivery).toHaveBeenLastCalledWith(
      paymentId,
      reissueChallengeId,
    );
    expect(deliveriesByKey.has(`OTP_EMAIL:${paymentId}:${reissueChallengeId}`)).toBe(true);
    expect(publishedVersions).toEqual([1, 11]);
  });
});
