import { describe, expect, it } from 'vitest';
import {
  KAFKA_TOPICS,
  bankingDomainEventSchema,
  emailDlqEnvelopeSchema,
  emailRetryEnvelopeSchema,
  paymentTimelineResponseSchema,
  projectorDlqEnvelopeSchema,
} from './events';

describe('Banking domain event contracts', () => {
  it('validates canonical PaymentCaptured and OTP claim-check envelopes with exact VND and microsecond timestamps', () => {
    const captured = bankingDomainEventSchema.parse({
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      aggregateVersion: 4,
      payerId: '33333333-3333-4333-8333-333333333333',
      payerSeq: '12',
      occurredAtUs: '2026-11-16T00:35:00.123456Z',
      eventType: 'banking.payment.captured.v1',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        payerId: '33333333-3333-4333-8333-333333333333',
        accountId: '44444444-4444-4444-8444-444444444444',
        obligationId: '55555555-5555-4555-8555-555555555555',
        amountVnd: '800000',
        recipientEmail: 'payer@example.test',
        journalId: '66666666-6666-4666-8666-666666666666',
        completedAt: '2026-11-16T00:35:00.123456Z',
      },
    });
    expect(captured.eventType).toBe('banking.payment.captured.v1');
    expect(KAFKA_TOPICS.PAYMENT_EVENTS).toBe('banking.payment.events.v1');

    // OTP request envelope strictly forbids carrying plaintext or encrypted OTP bytes
    const badOtp = bankingDomainEventSchema.safeParse({
      eventId: '11111111-1111-4111-8111-111111111112',
      schemaVersion: 1,
      aggregateType: 'EmailJob',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      aggregateVersion: 1,
      payerId: '33333333-3333-4333-8333-333333333333',
      payerSeq: '1',
      occurredAtUs: '2026-11-16T00:35:00.123456Z',
      eventType: 'banking.email.otp-requested.v1',
      payload: {
        kind: 'OTP_EMAIL',
        paymentId: '22222222-2222-4222-8222-222222222222',
        payerId: '33333333-3333-4333-8333-333333333333',
        recipientEmail: 'payer@example.test',
        expiresAt: '2026-11-16T00:40:00.123456Z',
        otp: '123456',
      },
    });
    expect(badOtp.success).toBe(false);
  });

  it('validates payment timeline view response contract', () => {
    const timeline = paymentTimelineResponseSchema.parse({
      paymentId: '22222222-2222-4222-8222-222222222222',
      invoiceId: '55555555-5555-4555-8555-555555555555',
      studentId: 'DEMO001',
      amountVnd: '800000',
      status: 'SUCCEEDED',
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      receiptStatus: 'ACCEPTED_BY_SMTP',
      steps: [
        {
          stepType: 'PAYMENT_INITIATED',
          title: 'Payment initiated',
          detail: 'OTP challenge issued for 800000 VND',
          occurredAt: '2026-11-16T00:34:00.100000Z',
        },
      ],
    });
    expect(timeline.steps).toHaveLength(1);
  });

  it('validates email retry and DLQ envelopes', () => {
    const retry = emailRetryEnvelopeSchema.parse({
      schemaVersion: 1,
      attempt: 2,
      deliverAfterEpochMs: 1794764784000,
      lastError: 'SMTP connection refused',
      originalEvent: {
        eventId: '11111111-1111-4111-8111-111111111113',
        schemaVersion: 1,
        aggregateType: 'EmailJob',
        aggregateId: '22222222-2222-4222-8222-222222222222',
        aggregateVersion: 1,
        payerId: '33333333-3333-4333-8333-333333333333',
        payerSeq: '7',
        occurredAtUs: '2026-11-16T00:35:00.123456Z',
        eventType: 'banking.email.receipt-requested.v1',
        payload: {
          kind: 'RECEIPT_EMAIL',
          paymentId: '22222222-2222-4222-8222-222222222222',
          payerId: '33333333-3333-4333-8333-333333333333',
          recipientEmail: 'payer@example.test',
          amountVnd: '800000',
          completedAt: '2026-11-16T00:35:00.123456Z',
        },
      },
    });
    expect(retry.attempt).toBe(2);

    const dlq = emailDlqEnvelopeSchema.parse({
      schemaVersion: 1,
      failedAtUs: '2026-11-16T00:36:00.123456Z',
      sourceTopic: KAFKA_TOPICS.EMAIL_RETRY_60S,
      reason: 'Max attempts exhausted',
      attempts: 4,
      rawValue: '{"bad":true}',
    });
    expect(dlq.sourceTopic).toBe(KAFKA_TOPICS.EMAIL_RETRY_60S);

    const projectorDlq = projectorDlqEnvelopeSchema.parse({
      schemaVersion: 1,
      failedAtUs: '2026-11-16T00:36:00.123456Z',
      sourceTopic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partition: 0,
      offset: '42',
      reason: 'Poison payload',
      rawKey: '33333333-3333-4333-8333-333333333333',
      rawValue: '{malformed',
    });
    expect(projectorDlq.partition).toBe(0);
    expect(projectorDlq.offset).toBe('42');
  });

  it('validates account reserve/capture/release and customer balance-updated domain events', () => {
    const accountId = '44444444-4444-4444-8444-444444444444';
    const customerId = '33333333-3333-4333-8333-333333333333';
    const paymentId = '22222222-2222-4222-8222-222222222222';

    const reserved = bankingDomainEventSchema.parse({
      eventId: '11111111-1111-4111-8111-111111111121',
      schemaVersion: 1,
      aggregateType: 'Account',
      aggregateId: accountId,
      aggregateVersion: 1,
      payerId: customerId,
      payerSeq: '2',
      occurredAtUs: '2026-11-25T05:00:00.123456Z',
      eventType: 'banking.account.funds-reserved.v1',
      payload: {
        accountId,
        customerId,
        paymentId,
        amountVnd: '800000',
        resultingPostedVnd: '10000000',
        resultingReservedVnd: '800000',
        resultingAvailableVnd: '9200000',
        expiresAt: '2026-11-25T05:15:00.000Z',
      },
    });
    expect(reserved.eventType).toBe('banking.account.funds-reserved.v1');

    const captured = bankingDomainEventSchema.parse({
      eventId: '11111111-1111-4111-8111-111111111122',
      schemaVersion: 1,
      aggregateType: 'Account',
      aggregateId: accountId,
      aggregateVersion: 1,
      payerId: customerId,
      payerSeq: '3',
      occurredAtUs: '2026-11-25T05:00:01.123456Z',
      eventType: 'banking.account.funds-captured.v1',
      payload: {
        accountId,
        customerId,
        paymentId,
        amountVnd: '800000',
        resultingPostedVnd: '9200000',
        resultingReservedVnd: '0',
        resultingAvailableVnd: '9200000',
        capturedAt: '2026-11-25T05:00:01.000Z',
      },
    });
    expect(captured.eventType).toBe('banking.account.funds-captured.v1');

    const released = bankingDomainEventSchema.parse({
      eventId: '11111111-1111-4111-8111-111111111123',
      schemaVersion: 1,
      aggregateType: 'Account',
      aggregateId: accountId,
      aggregateVersion: 1,
      payerId: customerId,
      payerSeq: '4',
      occurredAtUs: '2026-11-25T05:00:02.123456Z',
      eventType: 'banking.account.funds-released.v1',
      payload: {
        accountId,
        customerId,
        paymentId,
        amountVnd: '800000',
        reason: 'SAGA_COMPENSATION',
        resultingPostedVnd: '10000000',
        resultingReservedVnd: '0',
        resultingAvailableVnd: '10000000',
        releasedAt: '2026-11-25T05:00:02.000Z',
      },
    });
    expect(released.eventType).toBe('banking.account.funds-released.v1');

    const adjusted = bankingDomainEventSchema.parse({
      eventId: '11111111-1111-4111-8111-111111111124',
      schemaVersion: 1,
      aggregateType: 'Account',
      aggregateId: accountId,
      aggregateVersion: 1,
      payerId: customerId,
      payerSeq: '5',
      occurredAtUs: '2026-11-25T05:00:03.123456Z',
      eventType: 'banking.customer.balance-updated.v1',
      payload: {
        customerId,
        accountId,
        postedBalanceVnd: '15000000',
        reservedVnd: '800000',
        availableBalanceVnd: '14200000',
      },
    });
    expect(adjusted.eventType).toBe('banking.customer.balance-updated.v1');
  });
});
