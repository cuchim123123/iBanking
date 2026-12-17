import type {
  PostCaptureJournalCommand,
  PostCaptureJournalResult,
} from '../post-capture-journal/post-capture-journal.command';

export interface ProcessLedgerSagaCommand extends PostCaptureJournalCommand {
  readonly commandId: string;
  readonly fingerprint: string;
  readonly legacyFingerprint: string;
}

export interface LedgerSagaReply extends PostCaptureJournalResult {
  readonly replyId: string;
  readonly commandId: string;
  readonly paymentId: string;
  readonly recordedAt: string;
}
