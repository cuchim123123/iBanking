import { describe, expect, it } from 'vitest';
import { EmailDelivery } from './email-delivery.entity';

describe('EmailDelivery Entity', () => {
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const recipient = 'user@example.com';
  const now = new Date('2026-12-17T12:00:00Z');

  it('creates an EmailDelivery with default UNKNOWN status and formatted dedupeKey', () => {
    const delivery = EmailDelivery.create('OTP_EMAIL', paymentId, recipient, now);

    expect(delivery.dedupeKey).toBe(`OTP_EMAIL:${paymentId}`);
    expect(delivery.kind).toBe('OTP_EMAIL');
    expect(delivery.paymentId).toBe(paymentId);
    expect(delivery.recipientEmail).toBe(recipient);
    expect(delivery.status).toBe('UNKNOWN');
    expect(delivery.attempts).toBe(1);
    expect(delivery.lastError).toBeNull();
    expect(delivery.isTerminal()).toBe(false);
  });

  it('rejects invalid inputs on creation', () => {
    expect(() => EmailDelivery.create('OTP_EMAIL', '', recipient, now)).toThrow(
      'paymentId is required',
    );
    expect(() => EmailDelivery.create('OTP_EMAIL', paymentId, 'invalid-email', now)).toThrow(
      'valid recipientEmail is required',
    );
  });

  it('transitions to ACCEPTED_BY_SMTP on success and becomes terminal', () => {
    const delivery = EmailDelivery.create('OTP_EMAIL', paymentId, recipient, now);
    expect(delivery.claim(1, now, 1000)).toBe('CLAIMED');
    expect(delivery.complete(1, now, { kind: 'sent' }, false)).toBe(true);

    expect(delivery.status).toBe('ACCEPTED_BY_SMTP');
    expect(delivery.isTerminal()).toBe(true);

    // Further transitions are no-ops
    expect(delivery.complete(1, now, { kind: 'failed', reason: 'should not change' }, true)).toBe(
      false,
    );
    expect(delivery.status).toBe('ACCEPTED_BY_SMTP');
  });

  it('transitions to FAILED on non-exhausted failure and DLQ on exhausted failure', () => {
    const delivery = EmailDelivery.create('RECEIPT_EMAIL', paymentId, recipient, now);
    expect(delivery.claim(1, now, 1000)).toBe('CLAIMED');
    expect(delivery.complete(1, now, { kind: 'failed', reason: 'Connection timeout' }, false)).toBe(
      true,
    );

    expect(delivery.status).toBe('FAILED');
    expect(delivery.lastError).toBe('Connection timeout');
    expect(delivery.isTerminal()).toBe(false);

    expect(delivery.claim(2, now, 1000)).toBe('CLAIMED');
    expect(delivery.attempts).toBe(2);

    expect(delivery.complete(1, now, { kind: 'sent' }, true)).toBe(false);
    expect(
      delivery.complete(2, now, { kind: 'failed', reason: 'Max attempts reached' }, true),
    ).toBe(true);
    expect(delivery.status).toBe('DLQ');
    expect(delivery.isTerminal()).toBe(true);
  });

  it('transitions to SKIPPED_EXPIRED and becomes terminal', () => {
    const delivery = EmailDelivery.create('OTP_EMAIL', paymentId, recipient, now);
    expect(delivery.claim(1, now, 1000)).toBe('CLAIMED');
    expect(
      delivery.complete(1, now, { kind: 'skipped', reason: 'OTP expired before delivery' }, false),
    ).toBe(true);

    expect(delivery.status).toBe('SKIPPED_EXPIRED');
    expect(delivery.isTerminal()).toBe(true);
    expect(delivery.lastError).toBe('OTP expired before delivery');
  });

  it('reconstitutes properly from stored props', () => {
    const updatedAt = new Date('2026-11-18T00:00:00Z');
    const delivery = EmailDelivery.reconstitute({
      dedupeKey: `RECEIPT_EMAIL:${paymentId}`,
      kind: 'RECEIPT_EMAIL',
      paymentId,
      recipientEmail: recipient,
      status: 'ACCEPTED_BY_SMTP',
      attempts: 2,
      lastError: null,
      updatedAt,
    });

    expect(delivery.dedupeKey).toBe(`RECEIPT_EMAIL:${paymentId}`);
    expect(delivery.attempts).toBe(2);
    expect(delivery.isTerminal()).toBe(true);
    expect(delivery.updatedAt).toEqual(updatedAt);
  });
});
