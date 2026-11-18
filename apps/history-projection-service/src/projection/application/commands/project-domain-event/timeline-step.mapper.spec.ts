import { describe, expect, it } from 'vitest';
import type { ConsolidatedProjectionEvent } from '@ibanking/contracts';
import { buildProjectedTimelineStep } from './timeline-step.mapper';

describe('buildProjectedTimelineStep', () => {
  it('maps banking.payment.initiated.v1', () => {
    const event: ConsolidatedProjectionEvent = {
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      aggregateVersion: 1,
      payerId: '33333333-3333-4333-8333-333333333333',
      payerSeq: '1',
      occurredAtUs: '2026-11-18T10:00:00.000000Z',
      eventType: 'banking.payment.initiated.v1',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        payerId: '33333333-3333-4333-8333-333333333333',
        accountId: '44444444-4444-4444-8444-444444444444',
        obligationId: '55555555-5555-4555-8555-555555555555',
        obligationVersion: 'v1',
        amountVnd: '2000000',
        recipientEmail: 'payer@example.test',
        termsVersion: '2026.1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-18T10:05:00.000000Z',
        createdAt: '2026-11-18T10:00:00.000000Z',
      },
    };

    const step = buildProjectedTimelineStep(event);
    expect(step).not.toBeNull();
    expect(step?.stepType).toBe('PAYMENT_INITIATED');
    expect(step?.paymentId).toBe('22222222-2222-4222-8222-222222222222');
    expect(step?.detail).toContain('2000000 VND');
  });

  it('maps banking.payment.captured.v1', () => {
    const event: ConsolidatedProjectionEvent = {
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      aggregateVersion: 5,
      payerId: '33333333-3333-4333-8333-333333333333',
      payerSeq: '5',
      occurredAtUs: '2026-11-18T10:01:00.000000Z',
      eventType: 'banking.payment.captured.v1',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        payerId: '33333333-3333-4333-8333-333333333333',
        accountId: '44444444-4444-4444-8444-444444444444',
        obligationId: '55555555-5555-4555-8555-555555555555',
        amountVnd: '2000000',
        recipientEmail: 'payer@example.test',
        journalId: '66666666-6666-4666-8666-666666666666',
        completedAt: '2026-11-18T10:01:00.000000Z',
      },
    };

    const step = buildProjectedTimelineStep(event);
    expect(step).not.toBeNull();
    expect(step?.stepType).toBe('PAYMENT_SUCCEEDED');
    expect(step?.detail).toContain('journal 66666666-6666-4666-8666-666666666666');
  });

  it('returns null for tuition domain events', () => {
    const event = {
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      aggregateType: 'TuitionObligation',
      aggregateId: '55555555-5555-4555-8555-555555555555',
      aggregateVersion: 1,
      occurredAtUs: '2026-11-18T10:00:00.000000Z',
      eventType: 'tuition.obligation.issued.v1',
      payload: {
        obligationId: '55555555-5555-4555-8555-555555555555',
        mssv: 'SV123456',
        amountVnd: '2000000',
        version: 'v1',
        status: 'OPEN',
        updatedAt: '2026-11-18T10:00:00.000000Z',
      },
    } as unknown as ConsolidatedProjectionEvent;

    expect(buildProjectedTimelineStep(event)).toBeNull();
  });
});
