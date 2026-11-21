import { z } from 'zod';
import { normalizedUuidSchema } from './tuition';
import { positiveVndAmountSchema } from './vnd-amount';
import { utcMicrosecondIsoSchema } from './timestamps';

export const SAGA_COMMAND_TOPICS = {
  ACCOUNT_COMMANDS: 'banking.account.commands.v1',
  ACCOUNT_REPLIES: 'banking.account.replies.v1',
  LEDGER_COMMANDS: 'banking.ledger.commands.v1',
  LEDGER_REPLIES: 'banking.ledger.replies.v1',
  SAGA_DLQ: 'banking.saga.dlq.v1',
} as const;

export type SagaCommandTopic = (typeof SAGA_COMMAND_TOPICS)[keyof typeof SAGA_COMMAND_TOPICS];

export const sagaCommandTypeEnum = z.enum([
  'account.command.reserve-funds.v1',
  'account.command.capture-funds.v1',
  'account.command.release-funds.v1',
  'ledger.command.post-journal.v1',
]);
export type SagaCommandType = z.infer<typeof sagaCommandTypeEnum>;

export const sagaReplyTypeEnum = z.enum([
  'account.reply.reserve-funds.v1',
  'account.reply.capture-funds.v1',
  'account.reply.release-funds.v1',
  'ledger.reply.post-journal.v1',
]);
export type SagaReplyType = z.infer<typeof sagaReplyTypeEnum>;

export const sagaStepEnum = z.enum(['RESERVE', 'CAPTURE', 'RELEASE', 'POST_LEDGER']);
export type SagaCommandStep = z.infer<typeof sagaStepEnum>;

export const sagaReplyStatusEnum = z.enum(['SUCCESS', 'FAILED', 'REJECTED']);
export type SagaReplyStatus = z.infer<typeof sagaReplyStatusEnum>;

// ==========================================
// Command Payloads
// ==========================================

export const reserveFundsCommandPayloadSchema = z.strictObject({
  accountId: normalizedUuidSchema,
  paymentId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  ttlSeconds: z.number().int().positive().optional().default(900),
});
export type ReserveFundsCommandPayload = z.infer<typeof reserveFundsCommandPayloadSchema>;

export const captureFundsCommandPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
  operationReference: z.string().optional().default('SAGA_CAPTURE'),
});
export type CaptureFundsCommandPayload = z.infer<typeof captureFundsCommandPayloadSchema>;

export const releaseFundsCommandPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  reason: z.string().min(1),
});
export type ReleaseFundsCommandPayload = z.infer<typeof releaseFundsCommandPayloadSchema>;

export const postJournalCommandPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  payerAccountId: normalizedUuidSchema,
  amountVnd: positiveVndAmountSchema,
});
export type PostJournalCommandPayload = z.infer<typeof postJournalCommandPayloadSchema>;

// ==========================================
// Reply Payloads
// ==========================================

export const reserveFundsReplyPayloadSchema = z.strictObject({
  result: z.string().min(1),
  reservationId: z.string(),
  resultingAvailableVnd: z.string(),
});
export type ReserveFundsReplyPayload = z.infer<typeof reserveFundsReplyPayloadSchema>;

export const captureFundsReplyPayloadSchema = z.strictObject({
  result: z.string().min(1),
  capturedAmountVnd: z.string(),
  capturedAtIso: z.string(),
});
export type CaptureFundsReplyPayload = z.infer<typeof captureFundsReplyPayloadSchema>;

export const releaseFundsReplyPayloadSchema = z.strictObject({
  result: z.string().min(1),
  releasedAtIso: z.string(),
});
export type ReleaseFundsReplyPayload = z.infer<typeof releaseFundsReplyPayloadSchema>;

export const postJournalReplyPayloadSchema = z.strictObject({
  result: z.string().min(1),
  journalId: z.string(),
  alreadyPosted: z.boolean().optional(),
  postedAtIso: z.string(),
});
export type PostJournalReplyPayload = z.infer<typeof postJournalReplyPayloadSchema>;

// ==========================================
// Envelopes
// ==========================================

export const sagaCommandEnvelopeSchema = z.strictObject({
  commandId: normalizedUuidSchema,
  correlationId: normalizedUuidSchema, // paymentId
  sagaId: normalizedUuidSchema,
  sagaStep: sagaStepEnum,
  commandType: sagaCommandTypeEnum,
  timestamp: utcMicrosecondIsoSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type SagaCommandEnvelope = z.infer<typeof sagaCommandEnvelopeSchema>;

export const sagaReplyEnvelopeSchema = z.strictObject({
  replyId: normalizedUuidSchema,
  commandId: normalizedUuidSchema,
  correlationId: normalizedUuidSchema, // paymentId
  sagaId: normalizedUuidSchema,
  sagaStep: sagaStepEnum,
  replyType: sagaReplyTypeEnum,
  status: sagaReplyStatusEnum,
  code: z.string().optional(),
  timestamp: utcMicrosecondIsoSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type SagaReplyEnvelope = z.infer<typeof sagaReplyEnvelopeSchema>;

export const sagaDlqEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  failedAtUs: utcMicrosecondIsoSchema,
  sourceTopic: z.string().min(1),
  partition: z.number().int().min(0),
  offset: z.string().regex(/^[0-9]+$/),
  reason: z.string().min(1).max(512),
  rawKey: z.string().optional(),
  rawValue: z.string(),
});
export type SagaDlqEnvelope = z.infer<typeof sagaDlqEnvelopeSchema>;
