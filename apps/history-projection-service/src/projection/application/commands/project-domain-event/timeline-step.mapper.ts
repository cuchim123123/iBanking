import type { ConsolidatedProjectionEvent } from '@ibanking/contracts';
import type { ProjectedTimelineStep } from '../../ports/payment-projection-store.port';

function deliveryStatusTitleSuffix(status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN'): string {
  switch (status) {
    case 'ACCEPTED_BY_SMTP':
      return 'delivered to SMTP';
    case 'FAILED':
      return 'delivery failed';
    case 'UNKNOWN':
      return 'delivery unconfirmed';
  }
}

/**
 * Pure deterministic mapping from a canonical Banking domain/notification event
 * to an immutable timeline step for consolidated payment timelines.
 * Tuition and Student events enrich snapshots/cases without altering core timeline steps.
 */
export function buildProjectedTimelineStep(
  event: ConsolidatedProjectionEvent,
): ProjectedTimelineStep | null {
  switch (event.eventType) {
    case 'banking.customer.created.v1':
    case 'banking.customer.updated.v1':
    case 'banking.customer.balance-updated.v1':
    case 'banking.account.funds-reserved.v1':
    case 'banking.account.funds-captured.v1':
    case 'banking.account.funds-released.v1':
    case 'tuition.obligation.issued.v1':
    case 'tuition.confirmation.queued.v1':
    case 'tuition.obligation.settled.v1':
    case 'tuition.confirmation.rejected.v1':
    case 'tuition.confirmation.closed.v1':
    case 'student.registered.v1':
    case 'student.profile-updated.v1':
    case 'student.status-changed.v1':
      return null;

    case 'banking.payment.initiated.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'PAYMENT_INITIATED',
        title: 'Payment initiated',
        detail: `OTP challenge issued for ${event.payload.amountVnd} VND`,
        occurredAtIso: event.payload.createdAt,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.email.otp-requested.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'OTP_EMAIL_REQUESTED',
        title: 'OTP email requested',
        detail: `Verification email queued for ${event.payload.recipientEmail}`,
        occurredAtIso: event.occurredAtUs,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.email.receipt-requested.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'RECEIPT_EMAIL_REQUESTED',
        title: 'Receipt email queued',
        detail: `Receipt email queued for ${event.payload.amountVnd} VND`,
        occurredAtIso: event.occurredAtUs,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.email.delivery-recorded.v1': {
      const prefix = event.payload.kind === 'OTP_EMAIL' ? 'OTP email' : 'Receipt email';
      const stepType =
        event.payload.kind === 'OTP_EMAIL' ? 'OTP_EMAIL_DELIVERY' : 'RECEIPT_EMAIL_DELIVERY';
      const detail = event.payload.errorReason
        ? `${event.payload.status}: ${event.payload.errorReason}`
        : `SMTP status: ${event.payload.status}`;
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType,
        title: `${prefix} ${deliveryStatusTitleSuffix(event.payload.status)}`,
        detail,
        occurredAtIso: event.payload.recordedAt,
        aggregateVersion: event.payload.deliveryVersion,
      };
    }

    case 'banking.payment.otp-verified.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'OTP_VERIFIED',
        title: 'OTP verified',
        detail: 'Payment authorized and queued for settlement',
        occurredAtIso: event.payload.verifiedAt,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.payment.hold-placed.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'HOLD_PLACED',
        title: 'Funds reserved',
        detail: `Reserved ${event.payload.amountVnd} VND pending university settlement`,
        occurredAtIso: event.occurredAtUs,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.payment.university-confirmed.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'UNIVERSITY_CONFIRMED',
        title: 'University confirmed',
        detail: event.payload.settlementId
          ? `University accepted settlement (${event.payload.settlementId}); capturing funds`
          : 'University accepted settlement; capturing funds',
        occurredAtIso: event.payload.confirmedAt,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.payment.captured.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'PAYMENT_SUCCEEDED',
        title: 'Payment completed',
        detail: `Captured ${event.payload.amountVnd} VND (journal ${event.payload.journalId})`,
        occurredAtIso: event.payload.completedAt,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.payment.failed.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'PAYMENT_FAILED',
        title: 'Payment failed',
        detail: `Settlement failed (${event.payload.failureCode})${event.payload.releasedHold ? ' and hold released' : ''}`,
        occurredAtIso: event.payload.completedAt,
        aggregateVersion: event.aggregateVersion,
      };

    case 'banking.payment.expired.v1':
      return {
        eventId: event.eventId,
        paymentId: event.payload.paymentId,
        payerId: event.payerId,
        stepType: 'PAYMENT_EXPIRED',
        title: 'Payment expired',
        detail: 'Verification or settlement acceptance window expired',
        occurredAtIso: event.payload.completedAt,
        aggregateVersion: event.aggregateVersion,
      };
  }
}
