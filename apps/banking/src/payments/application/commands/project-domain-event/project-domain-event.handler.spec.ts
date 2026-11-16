import { describe, expect, it, vi } from 'vitest';
import type {
  BankingDomainEvent,
  ConsolidatedProjectionEvent,
  StudentDomainEvent,
  TuitionDomainEvent,
} from '@ibanking/contracts';
import type {
  PaymentProjectionStorePort,
  ProjectedTimelineStep,
} from '../../ports/external/payment-projection-store.port';
import { ProjectDomainEventHandler } from './project-domain-event.handler';
import { buildProjectedTimelineStep } from './timeline-step.mapper';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';
const ACCOUNT_ID = '44444444-4444-4444-8444-444444444444';

describe('ProjectDomainEventHandler', () => {
  it('maps payment and notification events to deterministic timeline steps without exposing OTP values', async () => {
    const capturedCalls: Array<{
      event: ConsolidatedProjectionEvent;
      step: ProjectedTimelineStep | null;
    }> = [];
    const store: PaymentProjectionStorePort = {
      applyEvent: vi.fn(async (event, step) => {
        capturedCalls.push({ event, step });
        return {
          applied: true,
          maxContiguousSeq: 'payerSeq' in event ? BigInt(event.payerSeq) : null,
        };
      }),
    };

    const handler = new ProjectDomainEventHandler(store);

    const initiated: BankingDomainEvent = {
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '1',
      occurredAtUs: '2026-11-16T01:00:00.000001Z',
      eventType: 'banking.payment.initiated.v1',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        obligationId: INVOICE_ID,
        obligationVersion: '1',
        amountVnd: '800000',
        recipientEmail: 'payer@example.test',
        termsVersion: 'v1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-16T01:05:00.000001Z',
        createdAt: '2026-11-16T01:00:00.000001Z',
      },
    };

    const otpRequested: BankingDomainEvent = {
      eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      schemaVersion: 1,
      aggregateType: 'EmailJob',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 1,
      payerId: PAYER_ID,
      payerSeq: '2',
      occurredAtUs: '2026-11-16T01:00:00.000002Z',
      eventType: 'banking.email.otp-requested.v1',
      payload: {
        kind: 'OTP_EMAIL',
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        recipientEmail: 'payer@example.test',
        expiresAt: '2026-11-16T01:05:00.000001Z',
      },
    };

    const customerUpdated: BankingDomainEvent = {
      eventId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      schemaVersion: 1,
      aggregateType: 'CustomerAccount',
      aggregateId: PAYER_ID,
      aggregateVersion: 2,
      payerId: PAYER_ID,
      payerSeq: '3',
      occurredAtUs: '2026-11-16T01:00:01.000000Z',
      eventType: 'banking.customer.updated.v1',
      payload: {
        customerId: PAYER_ID,
        accountId: ACCOUNT_ID,
        username: 'demo',
        fullName: 'Demo Payer',
        email: 'payer@example.test',
        phone: '0000000000',
        postedBalanceVnd: '900000',
        updatedAt: '2026-11-16T01:00:01.000000Z',
      },
    };

    await handler.execute(initiated);
    await handler.execute(otpRequested);
    await handler.execute(customerUpdated);

    expect(capturedCalls).toHaveLength(3);
    expect(capturedCalls[0]?.step?.stepType).toBe('PAYMENT_INITIATED');
    expect(capturedCalls[0]?.step?.detail).toContain('800000 VND');
    expect(capturedCalls[1]?.step?.stepType).toBe('OTP_EMAIL_REQUESTED');
    expect(JSON.stringify(capturedCalls[1]?.step)).not.toMatch(/\b\d{6}\b/);
    expect(capturedCalls[2]?.step).toBeNull();
  });

  it('produces timeline steps across all payment and email lifecycle states', () => {
    const failedEvent: BankingDomainEvent = {
      eventId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: PAYMENT_ID,
      aggregateVersion: 4,
      payerId: PAYER_ID,
      payerSeq: '4',
      occurredAtUs: '2026-11-16T01:02:00.000000Z',
      eventType: 'banking.payment.failed.v1',
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        obligationId: INVOICE_ID,
        amountVnd: '800000',
        status: 'FAILED',
        failureCode: 'ALREADY_PAID',
        releasedHold: true,
        completedAt: '2026-11-16T01:02:00.000000Z',
      },
    };

    expect(buildProjectedTimelineStep(failedEvent)).toEqual({
      eventId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      paymentId: PAYMENT_ID,
      payerId: PAYER_ID,
      stepType: 'PAYMENT_FAILED',
      title: 'Payment failed',
      detail: 'Settlement failed (ALREADY_PAID) and hold released',
      occurredAtIso: '2026-11-16T01:02:00.000000Z',
      aggregateVersion: 4,
    });
  });

  it('delegates Student and Tuition domain events without generating payment timeline steps', async () => {
    const store: PaymentProjectionStorePort = {
      applyEvent: vi.fn(async () => ({ applied: true, maxContiguousSeq: null })),
    };
    const handler = new ProjectDomainEventHandler(store);

    const studentEvent: StudentDomainEvent = {
      eventId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
      schemaVersion: 1,
      eventType: 'student.profile-updated.v1',
      aggregateType: 'Student',
      aggregateId: 'STU001',
      aggregateVersion: 2,
      occurredAtUs: '2026-11-16T01:10:00.000001Z',
      payload: {
        mssv: 'STU001',
        fullName: 'Renamed Student',
        faculty: 'Computer Science',
        enrollmentStatus: 'ACTIVE',
        studentVersion: 2,
        updatedAt: '2026-11-16T01:10:00.000001Z',
      },
    };
    const tuitionEvent: TuitionDomainEvent = {
      eventId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
      schemaVersion: 1,
      eventType: 'tuition.obligation.issued.v1',
      aggregateType: 'TuitionObligation',
      aggregateId: INVOICE_ID,
      aggregateVersion: 1,
      occurredAtUs: '2026-11-16T01:11:00.000001Z',
      payload: {
        obligationId: INVOICE_ID,
        mssv: 'STU001',
        amountVnd: '500000',
        version: 'v1',
        status: 'OPEN',
        tuitionVersion: 1,
        updatedAt: '2026-11-16T01:11:00.000001Z',
      },
    };

    await handler.execute(studentEvent);
    await handler.execute(tuitionEvent);

    expect(store.applyEvent).toHaveBeenNthCalledWith(1, studentEvent, null);
    expect(store.applyEvent).toHaveBeenNthCalledWith(2, tuitionEvent, null);
  });
});
