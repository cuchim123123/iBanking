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
