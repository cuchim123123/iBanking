import { describe, it, expect } from 'vitest';
import { OtpChallenge } from './otp-challenge.entity';
import { computeOtpFingerprint } from '../policies/otp-fingerprint.policy';

describe('OtpChallenge Domain Entity', () => {
  const secretKey = 'test-secret-key-32-bytes-long-super-safe';
  const validCode = '123456';
  const invalidCode = '654321';
  const validFingerprint = computeOtpFingerprint(secretKey, validCode);
  const invalidFingerprint = computeOtpFingerprint(secretKey, invalidCode);

  it('creates active challenge with 5-minute TTL bound (INV-006)', () => {
    const now = new Date('2026-11-18T10:00:00.000Z');
    const challenge = OtpChallenge.create({
      id: 'chal-1',
      paymentId: 'pay-1',
      payerId: 'payer-1',
      fingerprint: validFingerprint,
      now,
      ttlSeconds: 600, // Should be clamped to 300s (5m)
    });

    expect(challenge.status).toBe('ACTIVE');
    expect(challenge.failedAttempts).toBe(0);
    expect(challenge.expiresAt.toISOString()).toBe('2026-11-18T10:05:00.000Z');
  });

  it('verifies valid code and transitions to CONSUMED', () => {
    const now = new Date('2026-11-18T10:00:00.000Z');
    const challenge = OtpChallenge.create({
      id: 'chal-1',
      paymentId: 'pay-1',
      payerId: 'payer-1',
      fingerprint: validFingerprint,
      now,
    });

    const decision = challenge.verify(validFingerprint, new Date('2026-11-18T10:01:00.000Z'));
    expect(decision).toBe('VALID');
    expect(challenge.status).toBe('CONSUMED');

    // Re-verifying consumed challenge returns ALREADY_CONSUMED
    const secondDecision = challenge.verify(validFingerprint, new Date('2026-11-18T10:02:00.000Z'));
    expect(secondDecision).toBe('ALREADY_CONSUMED');
  });

  it('locks challenge after 3 failed attempts', () => {
    const now = new Date('2026-11-18T10:00:00.000Z');
    const challenge = OtpChallenge.create({
      id: 'chal-1',
      paymentId: 'pay-1',
      payerId: 'payer-1',
      fingerprint: validFingerprint,
      now,
    });

    expect(challenge.verify(invalidFingerprint, now)).toBe('INVALID');
    expect(challenge.failedAttempts).toBe(1);
    expect(challenge.status).toBe('ACTIVE');

    expect(challenge.verify(invalidFingerprint, now)).toBe('INVALID');
    expect(challenge.failedAttempts).toBe(2);
    expect(challenge.status).toBe('ACTIVE');

    expect(challenge.verify(invalidFingerprint, now)).toBe('LOCKED');
    expect(challenge.failedAttempts).toBe(3);
    expect(challenge.status).toBe('LOCKED');

    // Locked challenge rejects even valid code
    expect(challenge.verify(validFingerprint, now)).toBe('LOCKED');
  });

  it('expires challenge when now >= expiresAt', () => {
    const now = new Date('2026-11-18T10:00:00.000Z');
    const challenge = OtpChallenge.create({
      id: 'chal-1',
      paymentId: 'pay-1',
      payerId: 'payer-1',
      fingerprint: validFingerprint,
      now,
    });

    const pastExpiry = new Date('2026-11-18T10:05:00.001Z');
    expect(challenge.verify(validFingerprint, pastExpiry)).toBe('EXPIRED');
    expect(challenge.status).toBe('EXPIRED');
  });
});
