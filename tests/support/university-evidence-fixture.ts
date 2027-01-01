import type { ParticipantEvidencePort } from '../../apps/payment-service/src/payment/application/ports/participant-evidence.port';
import type { ParticipantEvidence } from '../../apps/payment-service/src/payment/domain/participant-evidence';
import { uuidv7 } from '@ibanking/contracts/uuid';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { Payment } from '../../apps/payment-service/src/payment/domain/payment.entity';
import type { UniversityEvidence } from '../../apps/payment-service/src/payment/domain/university-evidence';

export function prepareUniversityHold(payment: Payment, bankId: string): void {
  if (payment.status === 'PENDING_OTP') payment.markProcessing();
  const cutoff = new Date(Date.now() + 60_000);
  const envelope = {
    obligationId: payment.obligationId,
    expectedVersion: payment.obligationVersion,
    amountVnd: payment.amountVnd.toString(),
    currency: 'VND' as const,
    acceptUntil: cutoff.toISOString(),
  };
  payment.placeHold(cutoff, envelope, submissionFingerprint(bankId, payment.id, envelope));
}

export function acceptedUniversityEvidence(payment: Payment, bankId: string): UniversityEvidence {
  if (!payment.requestFingerprint || !payment.universityRequest()) {
    throw new Error('Fixture requires an active University submission');
  }
  return {
    bankId,
    paymentId: payment.id,
    requestFingerprint: payment.requestFingerprint,
    recordedAt: new Date().toISOString(),
    outcome: 'ACCEPTED',
    settlementId: uuidv7(),
  };
}

export function testAccountCapture(
  payment: Payment,
): Extract<ParticipantEvidence, { kind: 'RESERVATION' }> {
  return {
    kind: 'RESERVATION',
    paymentId: payment.id,
    accountId: payment.accountId,
    amountVnd: payment.amountVnd,
    status: 'CAPTURED',
  };
}

export function testCaptureJournal(
  payment: Payment,
  journalId = uuidv7(),
): Extract<ParticipantEvidence, { kind: 'JOURNAL' }> {
  return {
    kind: 'JOURNAL',
    paymentId: payment.id,
    journalId,
    operation: 'CAPTURE',
    entries: [
      { accountId: payment.accountId, amountVnd: -payment.amountVnd },
      { accountId: 'fixture-clearing', amountVnd: payment.amountVnd },
    ],
  };
}

export function completeFixturePayment(payment: Payment): void {
  prepareUniversityHold(payment, 'test-bank');
  if (
    payment.recordUniversityEvidence(
      acceptedUniversityEvidence(payment, 'test-bank'),
      'test-bank',
      true,
    ) !== 'APPLIED'
  )
    throw Error('Fixture cannot bind acceptance');
  payment.completeFromParticipantEvidence(
    testAccountCapture(payment),
    testCaptureJournal(payment),
    'test-bank',
    new Date(),
  );
}

export const fixtureJournalId = '01933df5-0000-7000-8000-000000000091';
export function participantOwnerFixture(payment: Payment): ParticipantEvidencePort {
  const journal = testCaptureJournal(payment, fixtureJournalId);
  return {
    inquire: async (_id, step) =>
      step === 'POST_LEDGER'
        ? journal
        : {
            kind: 'RESERVATION',
            paymentId: payment.id,
            accountId: payment.accountId,
            amountVnd: payment.amountVnd,
            status: step === 'RELEASE' ? 'RELEASED' : step === 'RESERVE' ? 'ACTIVE' : 'CAPTURED',
          },
  };
}
