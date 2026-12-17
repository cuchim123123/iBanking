export type ParticipantStep = 'RESERVE' | 'CAPTURE' | 'RELEASE' | 'POST_LEDGER';

export type ParticipantReply = {
  readonly replyId: string;
  readonly paymentId: string;
  readonly sagaId: string;
  readonly commandId: string;
  readonly assertedProof?: { readonly payerAccountId: string; readonly amountVnd: string };
} & (
  | { readonly outcome: 'FAILED'; readonly step: ParticipantStep; readonly code: string }
  | { readonly outcome: 'SUCCESS'; readonly step: 'RESERVE'; readonly reservationId: string }
  | { readonly outcome: 'SUCCESS'; readonly step: 'CAPTURE'; readonly capturedAmountVnd: string }
  | { readonly outcome: 'SUCCESS'; readonly step: 'RELEASE' }
  | { readonly outcome: 'SUCCESS'; readonly step: 'POST_LEDGER'; readonly journalId: string }
);

export type ParticipantEvidence =
  | {
      readonly kind: 'RESERVATION';
      readonly paymentId: string;
      readonly accountId: string | null;
      readonly amountVnd: bigint;
      readonly status: 'ACTIVE' | 'CAPTURED' | 'RELEASED';
    }
  | {
      readonly kind: 'JOURNAL';
      readonly paymentId: string;
      readonly journalId: string;
      readonly operation: string;
      readonly entries: readonly { accountId: string; amountVnd: bigint }[];
    };

export interface PaymentIdentity {
  readonly id: string;
  readonly accountId: string;
  readonly amountVnd: bigint;
}

export function confirmsParticipantEffect(
  payment: PaymentIdentity,
  reply: Extract<ParticipantReply, { outcome: 'SUCCESS' }>,
  evidence: ParticipantEvidence | null,
): boolean {
  if (reply.paymentId !== payment.id || evidence?.paymentId !== payment.id) return false;
  if (
    reply.assertedProof &&
    (reply.assertedProof.payerAccountId !== payment.accountId ||
      reply.assertedProof.amountVnd !== payment.amountVnd.toString())
  )
    return false;
  if (reply.step === 'POST_LEDGER') {
    return (
      evidence.kind === 'JOURNAL' &&
      evidence.journalId === reply.journalId &&
      confirmsLedgerCapture(payment, evidence)
    );
  }

  switch (reply.step) {
    case 'RESERVE':
      return (
        confirmsReservationState(payment, evidence, 'ACTIVE') && reply.reservationId === payment.id
      );
    case 'CAPTURE':
      return (
        confirmsReservationState(payment, evidence, 'CAPTURED') &&
        reply.capturedAmountVnd === payment.amountVnd.toString()
      );
    case 'RELEASE':
      return confirmsReservationState(payment, evidence, 'RELEASED');
  }
}

export function confirmsLedgerCapture(
  payment: PaymentIdentity,
  journal: Extract<ParticipantEvidence, { kind: 'JOURNAL' }>,
): boolean {
  return (
    journal.paymentId === payment.id &&
    journal.operation === 'CAPTURE' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(journal.journalId) &&
    journal.entries.length === 2 &&
    journal.entries.some(
      (entry) => entry.accountId === payment.accountId && entry.amountVnd === -payment.amountVnd,
    ) &&
    journal.entries.some(
      (entry) => entry.accountId !== payment.accountId && entry.amountVnd === payment.amountVnd,
    )
  );
}

export function confirmsReservationState(
  payment: PaymentIdentity,
  evidence: ParticipantEvidence | null,
  status: 'ACTIVE' | 'CAPTURED' | 'RELEASED',
): boolean {
  return (
    evidence?.kind === 'RESERVATION' &&
    evidence.paymentId === payment.id &&
    evidence.accountId === payment.accountId &&
    evidence.amountVnd === payment.amountVnd &&
    evidence.status === status
  );
}
