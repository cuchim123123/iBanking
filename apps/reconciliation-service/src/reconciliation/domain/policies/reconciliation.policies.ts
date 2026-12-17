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

export function terminalEffectsAgree(
  payment: {
    readonly payment_id: string;
    readonly account_id: string;
    readonly amount_vnd: string | number | bigint;
  },
  succeeded: boolean,
  hold: {
    readonly reservationId?: string;
    readonly accountId?: string;
    readonly status: string;
    readonly amountVnd: string;
  } | null,
  journal: {
    readonly payment_id: string;
    readonly operation: string;
    readonly entries: readonly {
      readonly account_id: string;
      readonly signed_amount_vnd: string | number | bigint;
    }[];
  } | null,
): boolean {
  const amount = BigInt(payment.amount_vnd);
  if (
    hold?.reservationId !== payment.payment_id ||
    hold.accountId !== payment.account_id ||
    BigInt(hold.amountVnd) !== amount ||
    hold.status !== (succeeded ? 'CAPTURED' : 'RELEASED')
  )
    return false;
  if (!succeeded) return journal === null;
  return (
    journal?.payment_id === payment.payment_id &&
    journal.operation === 'CAPTURE' &&
    journal.entries.length === 2 &&
    journal.entries.some(
      (e) => e.account_id === payment.account_id && BigInt(e.signed_amount_vnd) === -amount,
    ) &&
    journal.entries.some(
      (e) => e.account_id !== payment.account_id && BigInt(e.signed_amount_vnd) === amount,
    )
  );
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

export type OrphanHoldAlert = {
  readonly type: 'UNRESOLVED_SETTLEMENT_MISMATCH' | 'ORPHAN_HOLD_ALERT';
  readonly details: Record<string, unknown>;
};

export function evaluateOrphanHold(input: {
  ageMs: number;
  thresholdMinutes: number;
  amountVnd: string;
  paymentStatus: string | null;
  universityOutcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED' | 'UNAVAILABLE' | null;
}): OrphanHoldAlert | null {
  const { ageMs, thresholdMinutes, paymentStatus, universityOutcome } = input;
  const details = {
    ageMinutes: Math.floor(ageMs / 60_000),
    thresholdMinutes,
    amountVnd: input.amountVnd,
    paymentStatus: paymentStatus ?? 'NOT_FOUND',
    universityOutcome: universityOutcome ?? 'NOT_FOUND_404',
  };

  if (universityOutcome === 'ACCEPTED') {
    return {
      type: 'UNRESOLVED_SETTLEMENT_MISMATCH',
      details: { ...details, reason: 'ACTIVE_HOLD_WITH_ACCEPTANCE_OBSERVED' },
    };
  }

  if (universityOutcome === 'REJECTED' || universityOutcome === 'CLOSED') {
    return {
      type: 'ORPHAN_HOLD_ALERT',
      details: { ...details, reason: 'TERMINAL_OUTCOME_REQUIRES_PAYMENT_VERIFICATION' },
    };
  }

  if (universityOutcome === null && (paymentStatus === 'FAILED' || paymentStatus === 'EXPIRED')) {
    return {
      type: 'ORPHAN_HOLD_ALERT',
      details: { ...details, reason: 'UNIVERSITY_OUTCOME_MISSING' },
    };
  }

  return null;
}

export function agedHoldMs(
  createdAt: string,
  nowMs: number,
  thresholdMinutes: number,
): number | null {
  const ageMs = nowMs - Date.parse(createdAt);
  return Number.isFinite(ageMs) && ageMs >= thresholdMinutes * 60_000 ? ageMs : null;
}
