export interface CreateChallengeCommand {
  paymentId: string;
  payerId: string;
  recipientEmail: string;
  amountVnd: bigint;
  ttlSeconds?: number;
}
