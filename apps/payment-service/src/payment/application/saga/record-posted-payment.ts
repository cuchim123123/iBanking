import type { Payment, PaymentSaga } from '../../domain';
import type { ParticipantEvidence } from '../../domain/participant-evidence';
import { PaymentOutboxEventFactory } from '../events/payment-outbox-event.factory';
import type { SagaReplyTransaction } from '../ports/saga-reply.unit-of-work.port';

export async function recordPostedPayment(
  transaction: Pick<SagaReplyTransaction, 'savePayment' | 'saveSaga' | 'append'>,
  payment: Payment,
  saga: PaymentSaga,
  capture: ParticipantEvidence | null,
  journal: Extract<ParticipantEvidence, { kind: 'JOURNAL' }>,
  bankId: string,
  now: Date,
): Promise<void> {
  payment.completeFromParticipantEvidence(capture, journal, bankId, now);
  saga.complete(now);
  await transaction.savePayment(payment);
  await transaction.saveSaga(saga);
  // The successful obligation guard remains owned by this payment.
  await transaction.append(PaymentOutboxEventFactory.captured(payment, journal.journalId, now));
  await transaction.append(PaymentOutboxEventFactory.receiptRequested(payment, now));
}
