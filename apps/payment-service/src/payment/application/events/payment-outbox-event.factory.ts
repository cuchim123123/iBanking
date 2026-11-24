import { formatUtcMicrosecondIso, KAFKA_TOPICS } from '@ibanking/contracts';
import type { Payment } from '../../domain';
import type { PaymentOutboxPort } from '../ports/payment.ports';

type PaymentOutboxEvent = Parameters<PaymentOutboxPort['append']>[0];

export const PaymentOutboxEventFactory = {
  otpVerified(payment: Payment, now: Date = new Date()): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.payment.otp-verified.v1',
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partitionKey: payment.payerId,
      payload: {
        paymentId: payment.id,
        payerId: payment.payerId,
        status: 'PROCESSING',
        verifiedAt: formatUtcMicrosecondIso(now),
      },
    };
  },

  holdPlaced(payment: Payment, acceptUntil: Date): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.payment.hold-placed.v1',
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partitionKey: payment.payerId,
      payload: {
        paymentId: payment.id,
        payerId: payment.payerId,
        obligationId: payment.obligationId,
        amountVnd: payment.amountVnd.toString(),
        status: 'AWAITING_UNIVERSITY',
        acceptUntil: formatUtcMicrosecondIso(acceptUntil),
      },
    };
  },

  universityConfirmed(
    payment: Payment,
    settlementId?: string,
    now: Date = new Date(),
  ): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.payment.university-confirmed.v1',
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partitionKey: payment.payerId,
      payload: {
        paymentId: payment.id,
        payerId: payment.payerId,
        obligationId: payment.obligationId,
        ...(settlementId ? { settlementId } : {}),
        status: 'PROCESSING',
        confirmedAt: formatUtcMicrosecondIso(now),
      },
    };
  },

  captured(payment: Payment, journalId: string, now: Date = new Date()): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.payment.captured.v1',
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partitionKey: payment.payerId,
      payload: {
        paymentId: payment.id,
        payerId: payment.payerId,
        accountId: payment.accountId,
        obligationId: payment.obligationId,
        ...(payment.studentId ? { mssv: payment.studentId } : {}),
        amountVnd: payment.amountVnd.toString(),
        recipientEmail: payment.recipientEmail,
        journalId,
        completedAt: formatUtcMicrosecondIso(now),
      },
    };
  },

  receiptRequested(payment: Payment, now: Date = new Date()): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.email.receipt-requested.v1',
      topic: KAFKA_TOPICS.EMAIL_REQUESTS,
      partitionKey: payment.payerId,
      payload: {
        kind: 'RECEIPT_EMAIL',
        paymentId: payment.id,
        payerId: payment.payerId,
        recipientEmail: payment.recipientEmail,
        amountVnd: payment.amountVnd.toString(),
        completedAt: formatUtcMicrosecondIso(now),
      },
    };
  },

  failed(
    payment: Payment,
    failureCode: string,
    releasedHold: boolean,
    now: Date = new Date(),
  ): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.payment.failed.v1',
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partitionKey: payment.payerId,
      payload: {
        paymentId: payment.id,
        payerId: payment.payerId,
        obligationId: payment.obligationId,
        amountVnd: payment.amountVnd.toString(),
        status: 'FAILED',
        failureCode,
        releasedHold,
        completedAt: formatUtcMicrosecondIso(now),
      },
    };
  },

  expired(payment: Payment, now: Date = new Date()): PaymentOutboxEvent {
    return {
      aggregateType: 'Payment',
      aggregateId: payment.id,
      aggregateVersion: payment.version,
      payerId: payment.payerId,
      eventType: 'banking.payment.expired.v1',
      topic: KAFKA_TOPICS.PAYMENT_EVENTS,
      partitionKey: payment.payerId,
      payload: {
        paymentId: payment.id,
        payerId: payment.payerId,
        obligationId: payment.obligationId,
        status: 'EXPIRED',
        completedAt: formatUtcMicrosecondIso(now),
      },
    };
  },
};
