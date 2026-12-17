export const JOURNAL_READ_PORT = Symbol('JOURNAL_READ_PORT');

export interface JournalReadView {
  readonly journalId: string;
  readonly paymentId: string;
  readonly operation: 'CAPTURE' | 'ADJUSTMENT';
  readonly postedAtIso: string;
  readonly entries: ReadonlyArray<{
    readonly accountId: string;
    readonly signedAmountVnd: string;
  }>;
}

export interface JournalReadPort {
  findByPaymentId(paymentId: string): Promise<JournalReadView | null>;
}
