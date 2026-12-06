import {
  ConfirmationOperation,
  type ConfirmationRequest,
  type ConfirmationStatus,
} from '../../../domain/confirmation-operation';
import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';

export type Admission =
  ConfirmationStatus | { error: 'TOO_EARLY' | 'IDEMPOTENCY_CONFLICT' | 'INVALID_WINDOW' };

export type ConfirmationFingerprint = (
  bankId: string,
  paymentId: string,
  request: ConfirmationRequest,
) => string;

export async function processConfirmationSubmission(
  uow: ConfirmationUnitOfWork,
  hashRequest: ConfirmationFingerprint,
  params: {
    bankId: string;
    paymentId: string;
    submission: ConfirmationRequest;
    close: boolean;
  },
): Promise<Admission> {
  const { bankId, paymentId, submission, close } = params;
  const fingerprint = hashRequest(bankId, paymentId, submission);

  return uow.inSubmissionTransaction(bankId, paymentId, async (context) => {
    let locked = await context.findLocked();
    if (!locked) {
      const now = await context.now();
      const admission = ConfirmationOperation.admit({
        bankId,
        paymentId,
        fingerprint,
        requestEnvelope: submission,
        now,
        maxWindowSeconds: uow.maxWindowSeconds(),
        close,
      });
      if (admission.kind === 'REJECTED') {
        return { error: admission.error };
      }
      await context.insertNew(admission.operation);
      locked = await context.findLocked();
    }

    if (!locked) {
      throw new Error('Confirmation operation missing after insert');
    }

    const now = await context.now();
    const assessment = locked.operation.assessSubmission(fingerprint, now, close);

    if (assessment.kind === 'IDEMPOTENCY_CONFLICT') {
      return { error: 'IDEMPOTENCY_CONFLICT' };
    }
    if (assessment.kind === 'TERMINAL') {
      if (!locked.terminalResult) {
        throw new Error('Terminal confirmation operation missing persisted result');
      }
      return locked.terminalResult;
    }
    if (assessment.kind === 'WINDOW_ELAPSED') {
      const decision = locked.operation.closeElapsed(now);
      return context.finish(now, decision);
    }
    if (assessment.kind === 'TOO_EARLY') {
      return { error: 'TOO_EARLY' };
    }

    await context.enqueueDecision();
    return {
      outcome: 'QUEUED',
      bankId,
      paymentId,
      requestFingerprint: locked.operation.fingerprint,
      acceptUntil: locked.operation.acceptUntil.toISOString(),
    };
  });
}
