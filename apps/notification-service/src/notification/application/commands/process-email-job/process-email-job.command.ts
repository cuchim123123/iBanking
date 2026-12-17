type Recipient = {
  readonly paymentId: string;
  readonly payerId: string;
  readonly recipientEmail: string;
};

export type EmailJobEvent = {
  readonly eventId: string;
  readonly schemaVersion: 1;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly payerId: string;
  readonly payerSeq: string;
  readonly occurredAtUs: string;
} & (
  | {
      readonly eventType: 'banking.email.otp-requested.v1';
      readonly payload: Recipient & {
        readonly kind: 'OTP_EMAIL';
        readonly expiresAt: string;
        readonly challengeId?: string;
      };
    }
  | {
      readonly eventType: 'banking.email.receipt-requested.v1';
      readonly payload: Recipient & {
        readonly kind: 'RECEIPT_EMAIL';
        readonly amountVnd: string;
        readonly completedAt: string;
      };
    }
);

export interface ProcessEmailJobInput {
  readonly event: EmailJobEvent;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly sourceTopic?: string;
}

export type ProcessEmailJobOutcome =
  | { readonly outcome: 'SENT' | 'ALREADY_HANDLED' | 'BUSY' }
  | { readonly outcome: 'SKIPPED' | 'DLQ'; readonly reason: string }
  | { readonly outcome: 'RETRY'; readonly reason: string };
