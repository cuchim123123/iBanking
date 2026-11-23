export interface TerminalExportItemLike {
  readonly paymentId: string;
  readonly bankId: string;
  readonly outcome: string;
}

export interface PaymentSnapshotLike {
  readonly status: string;
  readonly amount_vnd: string | number | bigint;
  readonly created_at_iso: string;
  readonly completed_at_iso?: string | null;
}

export interface JournalSnapshotLike {
  readonly entries?: ReadonlyArray<{ readonly signed_amount_vnd: string | number | bigint }>;
}

export type TerminalEvaluationOutcome =
  | { readonly kind: 'MATCHED' }
  | {
      readonly kind: 'QUARANTINE';
      readonly reason: string;
      readonly payload: Record<string, unknown>;
    };

export function evaluateTerminalSettlementMatch(
  item: TerminalExportItemLike,
  expectedBankId: string,
  payment: { readonly status: string } | null,
): TerminalEvaluationOutcome {
  if (item.bankId !== expectedBankId) {
    return {
      kind: 'QUARANTINE',
      reason: 'BANK_ID_MISMATCH',
      payload: { terminal: item, expectedBankId },
    };
  }

  if (!payment) {
    return {
      kind: 'QUARANTINE',
      reason: 'PAYMENT_RECORD_NOT_FOUND',
      payload: { terminal: item },
    };
  }

  if (item.outcome === 'ACCEPTED') {
    if (payment.status === 'FAILED' || payment.status === 'EXPIRED') {
      return {
        kind: 'QUARANTINE',
        reason: 'PAYMENT_STATUS_CONFLICT_UNIVERSITY_ACCEPTED',
        payload: { paymentStatus: payment.status, terminal: item },
      };
    }
    return { kind: 'MATCHED' };
  }

  if (payment.status === 'SUCCEEDED') {
    return {
      kind: 'QUARANTINE',
      reason: 'PAYMENT_STATUS_CONFLICT_UNIVERSITY_REJECTED',
      payload: { paymentStatus: payment.status, terminal: item },
    };
  }
  return { kind: 'MATCHED' };
}

export type AccountingLagEvaluation =
  | { readonly kind: 'SKIP' }
  | { readonly kind: 'HEALTHY' }
  | { readonly kind: 'WITHIN_THRESHOLD' }
  | { readonly kind: 'AMOUNT_MISMATCH'; readonly details: Record<string, unknown> }
  | {
      readonly kind: 'LAG_ALERT';
      readonly elapsedSeconds: number;
      readonly details: Record<string, unknown>;
    };

export function evaluateAccountingLag(
  payment: PaymentSnapshotLike | null,
  journal: JournalSnapshotLike | null,
  nowMs: number,
  thresholdSeconds: number,
): AccountingLagEvaluation {
  if (!payment || payment.status !== 'SUCCEEDED') {
    return { kind: 'SKIP' };
  }

  if (journal) {
    const entries = journal.entries ?? [];
    const sum = entries.reduce((acc, e) => acc + BigInt(e.signed_amount_vnd), 0n);
    const debitEntry = entries.find((e) => BigInt(e.signed_amount_vnd) < 0n);
    const journalAmount = debitEntry ? -BigInt(debitEntry.signed_amount_vnd) : null;
    const expectedAmount = BigInt(payment.amount_vnd);

    const isCorruptOrMismatched =
      entries.length < 2 ||
      sum !== 0n ||
      journalAmount === null ||
      journalAmount !== expectedAmount;

    if (isCorruptOrMismatched) {
      return {
        kind: 'AMOUNT_MISMATCH',
        details: {
          entryCount: entries.length,
          balanceSumVnd: sum.toString(),
          journalAmountVnd: journalAmount?.toString() ?? 'NONE',
          paymentAmountVnd: String(payment.amount_vnd),
        },
      };
    }
    return { kind: 'HEALTHY' };
  }

  const completedAtMs = payment.completed_at_iso
    ? new Date(payment.completed_at_iso).getTime()
    : new Date(payment.created_at_iso).getTime();
  const elapsedMs = nowMs - completedAtMs;
  if (elapsedMs >= thresholdSeconds * 1000) {
    const elapsedSeconds = Math.floor(elapsedMs / 1000);
    return {
      kind: 'LAG_ALERT',
      elapsedSeconds,
      details: {
        elapsedSeconds,
        thresholdSeconds,
        status: payment.status,
        completedAt: payment.completed_at_iso,
      },
    };
  }
  return { kind: 'WITHIN_THRESHOLD' };
}

export type OrphanHoldEvaluation =
  | { readonly kind: 'SKIP' }
  | { readonly kind: 'ACCEPTED_CONFLICT'; readonly details: Record<string, unknown> }
  | { readonly kind: 'QUEUED_RETAIN' }
  | { readonly kind: 'UNRESOLVED_RETAIN'; readonly paymentStatus: string }
  | {
      readonly kind: 'PROVEN_ORPHAN';
      readonly ageMinutes: number;
      readonly details: Record<string, unknown>;
    };

export function evaluateOrphanHold(input: {
  ageMs: number;
  thresholdMinutes: number;
  amountVnd: string | number | bigint;
  paymentStatus: string | null;
  uniOutcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED' | null;
}): OrphanHoldEvaluation {
  const { ageMs, thresholdMinutes, paymentStatus, uniOutcome } = input;
  const amountVnd = String(input.amountVnd);
  if (ageMs < thresholdMinutes * 60 * 1000) {
    return { kind: 'SKIP' };
  }

  if (uniOutcome === 'ACCEPTED') {
    return {
      kind: 'ACCEPTED_CONFLICT',
      details: {
        reason: 'PAYMENT_STATUS_CONFLICT_UNIVERSITY_ACCEPTED',
        universityOutcome: uniOutcome,
        amountVnd,
      },
    };
  }

  if (uniOutcome === 'QUEUED') {
    return { kind: 'QUEUED_RETAIN' };
  }

  const provenOrphan =
    uniOutcome === 'REJECTED' ||
    uniOutcome === 'CLOSED' ||
    (uniOutcome === null && (paymentStatus === 'FAILED' || paymentStatus === 'EXPIRED'));

  if (!provenOrphan) {
    return { kind: 'UNRESOLVED_RETAIN', paymentStatus: paymentStatus ?? 'NOT_FOUND' };
  }

  const ageMinutes = Math.floor(ageMs / 60000);
  return {
    kind: 'PROVEN_ORPHAN',
    ageMinutes,
    details: {
      ageMinutes,
      thresholdMinutes,
      amountVnd,
      paymentStatus: paymentStatus ?? 'NOT_FOUND',
      universityOutcome: uniOutcome ?? 'NOT_FOUND_404',
    },
  };
}
