export interface PostCaptureJournalCommand {
  readonly paymentId: string;
  readonly payerAccountId: string;
  readonly amountVnd: bigint;
}

export interface PostCaptureJournalResult {
  readonly journalId: string;
  readonly alreadyPosted: boolean;
  readonly postedAtIso: string;
}
