import { describe, expect, it } from 'vitest';
import {
  applyPaymentOrEmailEventToCase,
  type PaymentHistoryCaseState,
  type PaymentOrEmailProjectionEvent,
} from './payment-case-projection.mapper';

function createEmptyCaseState(
  paymentId: string,
  payerId: string,
  obligationId: string,
): PaymentHistoryCaseState<string> {
  return {
    paymentId,
    payerId,
    obligationId,
    mssv: null,
    amountVnd: null,
    amountVndText: null,
    status: 'PENDING_OTP',
    failureCode: null,
    otpDeliveryStatus: 'REQUESTED',
    receiptDeliveryStatus: 'NOT_QUEUED',
    otpExpiresAt: null,
    createdAt: null,
    createdAtIso: null,
    sortAtIso: '1970-01-01T00:00:00.000000Z',
    completedAt: null,
    completedAtIso: null,
    postedAt: null,
    postedAtIso: null,
    journalId: null,
    payer: { customerId: payerId, fullName: null, email: null },
    student: {
      mssv: null,
      beneficiaryNameAtPayment: null,
      currentFullName: null,
      faculty: null,
      enrollmentStatus: null,
      studentVersion: null,
    },
    tuition: {
      obligationId,
      academicTerm: null,
      obligationVersion: null,
      status: null,
      settlementId: null,
      rejectionCode: null,
      tuitionVersion: null,
    },
    receipt: { deliveryStatus: 'NOT_QUEUED', recipientEmail: null, lastError: null },
    _sources: {
      lastPaymentVersion: 0,
      lastOtpVersion: 0,
      lastReceiptVersion: 0,
      tuitionVersion: '0',
      studentVersion: '0',
      projectionGeneration: 1,
    },
  };
}

describe('payment-case-projection.mapper', () => {
  it('applies initiated -> captured events via handler registry and ignores stale lower-version events', () => {
    const state = createEmptyCaseState('pay-proj-1', 'payer-1', 'obl-1');

    const initiated: PaymentOrEmailProjectionEvent = {
      eventId: 'evt-1',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: 'pay-proj-1',
      aggregateVersion: 1,
      payerId: 'payer-1',
      payerSeq: '1',
      occurredAtUs: '2026-11-23T10:00:00.000000Z',
      eventType: 'banking.payment.initiated.v1',
      payload: {
        paymentId: 'pay-proj-1',
        payerId: 'payer-1',
        accountId: 'acc-1',
        obligationId: 'obl-1',
        obligationVersion: '1',
        mssv: 'SV001',
        studentName: 'Nguyen Van A',
        amountVnd: '1500000',
        termsVersion: '2026.1',
        status: 'PENDING_OTP',
        otpDeliveryStatus: 'REQUESTED',
        otpExpiresAt: '2026-11-23T10:05:00.000000Z',
        createdAt: '2026-11-23T10:00:00.000000Z',
        recipientEmail: 'a@example.test',
      },
    };
    applyPaymentOrEmailEventToCase(state, initiated, (v) => String(v));
    expect(state.status).toBe('PENDING_OTP');
    expect(state.amountVndText).toBe('1500000');

    const captured: PaymentOrEmailProjectionEvent = {
      eventId: 'evt-2',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: 'pay-proj-1',
      aggregateVersion: 5,
      payerId: 'payer-1',
      payerSeq: '5',
      occurredAtUs: '2026-11-23T10:01:00.000000Z',
      eventType: 'banking.payment.captured.v1',
      payload: {
        paymentId: 'pay-proj-1',
        payerId: 'payer-1',
        accountId: 'acc-1',
        obligationId: 'obl-1',
        mssv: 'SV001',
        amountVnd: '1500000',
        journalId: 'jnl-1',
        completedAt: '2026-11-23T10:01:00.000000Z',
        recipientEmail: 'a@example.test',
      },
    };
    applyPaymentOrEmailEventToCase(state, captured, (v) => String(v));
    expect(state.status).toBe('SUCCEEDED');
    expect(state.tuition.status).toBe('PAID');
    expect(state.journalId).toBe('jnl-1');

    // Stale lower aggregateVersion (e.g. hold-placed version 3 arriving late) must not downgrade SUCCEEDED
    const staleHold: PaymentOrEmailProjectionEvent = {
      eventId: 'evt-3',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: 'pay-proj-1',
      aggregateVersion: 3,
      payerId: 'payer-1',
      payerSeq: '3',
      occurredAtUs: '2026-11-23T10:00:30.000000Z',
      eventType: 'banking.payment.hold-placed.v1',
      payload: {
        paymentId: 'pay-proj-1',
        payerId: 'payer-1',
        obligationId: 'obl-1',
        amountVnd: '1500000',
        status: 'AWAITING_UNIVERSITY',
        acceptUntil: '2026-11-23T10:15:00.000000Z',
      },
    };
    applyPaymentOrEmailEventToCase(state, staleHold, (v) => String(v));
    expect(state.status).toBe('SUCCEEDED');
    expect(state.tuition.status).toBe('PAID');
  });

  it('refreshes otpDeliveryStatus and otpExpiresAt when a reissued OTP challenge (generation > 1) arrives', () => {
    const state = createEmptyCaseState('pay-proj-2', 'payer-1', 'obl-1');
    applyPaymentOrEmailEventToCase(
      state,
      {
        eventId: 'evt-deliv-1',
        schemaVersion: 1,
        aggregateType: 'EmailJob',
        aggregateId: 'pay-proj-2',
        aggregateVersion: 1,
        payerId: 'payer-1',
        payerSeq: '1',
        occurredAtUs: '2026-11-23T10:00:05.000000Z',
        eventType: 'banking.email.delivery-recorded.v1',
        payload: {
          kind: 'OTP_EMAIL',
          paymentId: 'pay-proj-2',
          payerId: 'payer-1',
          deliveryVersion: 1,
          status: 'ACCEPTED_BY_SMTP',
          recordedAt: '2026-11-23T10:00:05.000000Z',
        },
      },
      (v) => String(v),
    );
    expect(state.otpDeliveryStatus).toBe('ACCEPTED_BY_SMTP');

    applyPaymentOrEmailEventToCase(
      state,
      {
        eventId: 'evt-reissue-req-2',
        schemaVersion: 1,
        aggregateType: 'EmailJob',
        aggregateId: 'pay-proj-2',
        aggregateVersion: 2,
        payerId: 'payer-1',
        payerSeq: '2',
        occurredAtUs: '2026-11-23T10:02:00.000000Z',
        eventType: 'banking.email.otp-requested.v1',
        payload: {
          kind: 'OTP_EMAIL',
          paymentId: 'pay-proj-2',
          payerId: 'payer-1',
          recipientEmail: 'a@example.test',
          expiresAt: '2026-11-23T10:07:00.000000Z',
          challengeId: '11111111-1111-4111-8111-111111111112',
        },
      },
      (v) => String(v),
    );
    expect(state.otpDeliveryStatus).toBe('REQUESTED');
    expect(state.otpExpiresAt?.toISOString()).toBe('2026-11-23T10:07:00.000Z');

    applyPaymentOrEmailEventToCase(
      state,
      {
        eventId: 'evt-deliv-2',
        schemaVersion: 1,
        aggregateType: 'EmailJob',
        aggregateId: 'pay-proj-2',
        aggregateVersion: 2,
        payerId: 'payer-1',
        payerSeq: '3',
        occurredAtUs: '2026-11-23T10:02:02.000000Z',
        eventType: 'banking.email.delivery-recorded.v1',
        payload: {
          kind: 'OTP_EMAIL',
          paymentId: 'pay-proj-2',
          payerId: 'payer-1',
          deliveryVersion: 11,
          status: 'ACCEPTED_BY_SMTP',
          recordedAt: '2026-11-23T10:02:02.000000Z',
        },
      },
      (v) => String(v),
    );
    expect(state.otpDeliveryStatus).toBe('ACCEPTED_BY_SMTP');
    expect(state._sources.lastOtpVersion).toBe(11);
  });
});
