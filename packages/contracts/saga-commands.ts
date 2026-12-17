import { z } from 'zod';
import { normalizedUuidSchema } from './tuition';
import { nonNegativeVndAmountSchema, positiveVndAmountSchema } from './vnd-amount';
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

// Request identity is a claim by the Payment coordinator. A participant verifies
// the dimensions it owns before acting. The separately named proof is a witness
// to participant-owned state, never a copy of unverified request identity.
const requestIdentitySchema = z.strictObject({
  partnerBankId: z.string().min(1),
  obligationId: z.uuid(),
  obligationVersion: z.string().min(1),
  payerAccountId: z.uuid(),
  amountVnd: positiveVndAmountSchema,
});

const participantProofSchema = z.strictObject({
  payerAccountId: z.uuid(),
  amountVnd: positiveVndAmountSchema,
});

const reserveFundsWirePayloadSchema = z.strictObject({
  accountId: z.uuid(),
  paymentId: z.uuid(),
  amountVnd: positiveVndAmountSchema,
  ttlSeconds: z.number().int().positive().optional(),
  identity: requestIdentitySchema.optional(),
});

const captureFundsWirePayloadSchema = z.strictObject({
  paymentId: z.uuid(),
  amountVnd: positiveVndAmountSchema,
  operationReference: z.string().min(1).optional(),
  identity: requestIdentitySchema.optional(),
});

export const reserveFundsCommandPayloadSchema = reserveFundsWirePayloadSchema.extend({
  ttlSeconds: reserveFundsWirePayloadSchema.shape.ttlSeconds.default(900),
});
export type ReserveFundsCommandPayload = z.infer<typeof reserveFundsCommandPayloadSchema>;

export const captureFundsCommandPayloadSchema = captureFundsWirePayloadSchema.extend({
  operationReference:
    captureFundsWirePayloadSchema.shape.operationReference.default('SAGA_CAPTURE'),
});
export type CaptureFundsCommandPayload = z.infer<typeof captureFundsCommandPayloadSchema>;

export const releaseFundsCommandPayloadSchema = z.strictObject({
  paymentId: z.uuid(),
  reason: z.string().min(1),
  identity: requestIdentitySchema.optional(),
});
export type ReleaseFundsCommandPayload = z.infer<typeof releaseFundsCommandPayloadSchema>;

export const postJournalCommandPayloadSchema = z.strictObject({
  paymentId: z.uuid(),
  payerAccountId: z.uuid(),
  amountVnd: positiveVndAmountSchema,
  identity: requestIdentitySchema.optional(),
});
export type PostJournalCommandPayload = z.infer<typeof postJournalCommandPayloadSchema>;

const reserveSuccessfulCodes = z.enum(['SUCCESS', 'ALREADY_RESERVED']);
const captureSuccessfulCodes = z.enum(['SUCCESS', 'ALREADY_CAPTURED']);
const releaseSuccessfulCodes = z.enum(['SUCCESS', 'ALREADY_RELEASED']);
const ledgerSuccessfulCodes = z.enum(['COMMITTED', 'SUCCESS']);

const reserveFailureCodes = z.enum([
  'INSUFFICIENT_FUNDS',
  'ACCOUNT_NOT_FOUND',
  'ALREADY_CAPTURED',
  'ALREADY_RELEASED',
  'CONFLICT',
  'INVALID_AMOUNT',
]);
const captureFailureCodes = z.enum([
  'RESERVATION_NOT_FOUND',
  'RESERVATION_RELEASED',
  'AMOUNT_MISMATCH',
  'INVALID_AMOUNT',
]);
const releaseFailureCodes = z.enum(['RESERVATION_NOT_FOUND', 'ALREADY_CAPTURED']);

// Owner timestamps may carry milliseconds (JS legacy) or microseconds (PostgreSQL).
const effectTimeSchema = z.iso.datetime();

export const reserveFundsReplyPayloadSchema = z.strictObject({
  result: reserveSuccessfulCodes,
  reservationId: normalizedUuidSchema,
  resultingAvailableVnd: nonNegativeVndAmountSchema,
  proof: participantProofSchema.optional(),
});
export type ReserveFundsReplyPayload = z.infer<typeof reserveFundsReplyPayloadSchema>;

export const captureFundsReplyPayloadSchema = z.strictObject({
  result: captureSuccessfulCodes,
  capturedAmountVnd: positiveVndAmountSchema,
  capturedAtIso: effectTimeSchema,
  proof: participantProofSchema.optional(),
});
export type CaptureFundsReplyPayload = z.infer<typeof captureFundsReplyPayloadSchema>;

export const releaseFundsReplyPayloadSchema = z.strictObject({
  result: releaseSuccessfulCodes,
  releasedAtIso: effectTimeSchema,
  proof: participantProofSchema.optional(),
});
export type ReleaseFundsReplyPayload = z.infer<typeof releaseFundsReplyPayloadSchema>;

export const postJournalReplyPayloadSchema = z.strictObject({
  result: ledgerSuccessfulCodes,
  journalId: normalizedUuidSchema,
  alreadyPosted: z.boolean().optional(),
  postedAtIso: effectTimeSchema,
  proof: participantProofSchema.optional(),
});
export type PostJournalReplyPayload = z.infer<typeof postJournalReplyPayloadSchema>;

const commandIdentity = {
  commandId: normalizedUuidSchema,
  correlationId: normalizedUuidSchema,
  sagaId: normalizedUuidSchema,
  timestamp: utcMicrosecondIsoSchema.pipe(effectTimeSchema),
};

export const sagaCommandEnvelopeSchema = z
  .discriminatedUnion('commandType', [
    z.strictObject({
      ...commandIdentity,
      commandType: z.literal('account.command.reserve-funds.v1'),
      sagaStep: z.literal('RESERVE'),
      payload: reserveFundsWirePayloadSchema,
    }),
    z.strictObject({
      ...commandIdentity,
      commandType: z.literal('account.command.capture-funds.v1'),
      sagaStep: z.literal('CAPTURE'),
      payload: captureFundsWirePayloadSchema,
    }),
    z.strictObject({
      ...commandIdentity,
      commandType: z.literal('account.command.release-funds.v1'),
      sagaStep: z.literal('RELEASE'),
      payload: releaseFundsCommandPayloadSchema,
    }),
    z.strictObject({
      ...commandIdentity,
      commandType: z.literal('ledger.command.post-journal.v1'),
      sagaStep: z.literal('POST_LEDGER'),
      payload: postJournalCommandPayloadSchema,
    }),
  ])
  .superRefine((command, ctx) => {
    const { payload } = command;
    if (
      command.sagaId !== command.correlationId ||
      payload.paymentId.toLowerCase() !== command.correlationId
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['correlationId'],
        message: 'Saga and payment identities must match',
      });
    }
    if (!payload.identity) return;
    const account =
      'accountId' in payload
        ? payload.accountId
        : 'payerAccountId' in payload
          ? payload.payerAccountId
          : null;
    if (account && account.toLowerCase() !== payload.identity.payerAccountId.toLowerCase()) {
      ctx.addIssue({
        code: 'custom',
        path: ['payload', 'identity', 'payerAccountId'],
        message: 'Account identities must match',
      });
    }
    if ('amountVnd' in payload && payload.amountVnd !== payload.identity.amountVnd) {
      ctx.addIssue({
        code: 'custom',
        path: ['payload', 'identity', 'amountVnd'],
        message: 'Amounts must match',
      });
    }
  });

export type ValidatedSagaCommandEnvelope = z.infer<typeof sagaCommandEnvelopeSchema>;

/** Producer compatibility shape. Consumers should use the validated discriminant. */
export interface SagaCommandEnvelope {
  readonly commandId: string;
  readonly correlationId: string;
  readonly sagaId: string;
  readonly sagaStep: SagaCommandStep;
  readonly commandType: SagaCommandType;
  readonly timestamp: string;
  readonly payload: Record<string, unknown>;
}

const replyIdentity = {
  ...commandIdentity,
  replyId: normalizedUuidSchema,
  code: z.string().min(1).optional(),
};

const failureStatus = z.enum(['FAILED', 'REJECTED']);
const reserveReply = {
  ...replyIdentity,
  replyType: z.literal('account.reply.reserve-funds.v1'),
  sagaStep: z.literal('RESERVE'),
};
const captureReply = {
  ...replyIdentity,
  replyType: z.literal('account.reply.capture-funds.v1'),
  sagaStep: z.literal('CAPTURE'),
};
const releaseReply = {
  ...replyIdentity,
  replyType: z.literal('account.reply.release-funds.v1'),
  sagaStep: z.literal('RELEASE'),
};
const ledgerReply = {
  ...replyIdentity,
  replyType: z.literal('ledger.reply.post-journal.v1'),
  sagaStep: z.literal('POST_LEDGER'),
};

export const sagaReplyEnvelopeSchema = z
  .discriminatedUnion('replyType', [
    z.discriminatedUnion('status', [
      z.strictObject({
        ...reserveReply,
        status: z.literal('SUCCESS'),
        payload: reserveFundsReplyPayloadSchema,
      }),
      z.strictObject({
        ...reserveReply,
        status: failureStatus,
        payload: z.strictObject({
          result: reserveFailureCodes,
          reservationId: z.union([normalizedUuidSchema, z.literal('')]),
          resultingAvailableVnd: nonNegativeVndAmountSchema,
        }),
      }),
    ]),
    z.discriminatedUnion('status', [
      z.strictObject({
        ...captureReply,
        status: z.literal('SUCCESS'),
        payload: captureFundsReplyPayloadSchema,
      }),
      z.strictObject({
        ...captureReply,
        status: failureStatus,
        payload: z.strictObject({
          result: captureFailureCodes,
          capturedAmountVnd: z.literal('0'),
          capturedAtIso: z.literal(''),
        }),
      }),
    ]),
    z.discriminatedUnion('status', [
      z.strictObject({
        ...releaseReply,
        status: z.literal('SUCCESS'),
        payload: releaseFundsReplyPayloadSchema,
      }),
      z.strictObject({
        ...releaseReply,
        status: failureStatus,
        payload: z.strictObject({ result: releaseFailureCodes, releasedAtIso: z.literal('') }),
      }),
    ]),
    z.discriminatedUnion('status', [
      z.strictObject({
        ...ledgerReply,
        status: z.literal('SUCCESS'),
        payload: postJournalReplyPayloadSchema,
      }),
      z.strictObject({
        ...ledgerReply,
        status: failureStatus,
        payload: z.strictObject({
          result: z
            .string()
            .min(1)
            .refine((code) => !ledgerSuccessfulCodes.safeParse(code).success),
          journalId: z.literal('').optional(),
          postedAtIso: z.literal('').optional(),
          alreadyPosted: z.literal(false).optional(),
        }),
      }),
    ]),
  ])
  .superRefine((reply, ctx) => {
    if (reply.sagaId !== reply.correlationId) {
      ctx.addIssue({
        code: 'custom',
        path: ['correlationId'],
        message: 'Saga and payment identities must match',
      });
    }
    if (reply.code !== undefined && reply.code !== reply.payload.result) {
      ctx.addIssue({ code: 'custom', path: ['code'], message: 'Result and code must match' });
    }
    if (
      reply.replyType === 'account.reply.reserve-funds.v1' &&
      reply.payload.reservationId &&
      reply.payload.reservationId !== reply.correlationId
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['payload', 'reservationId'],
        message: 'Reservation must identify this payment',
      });
    }
    if (
      reply.replyType === 'account.reply.capture-funds.v1' &&
      reply.status === 'SUCCESS' &&
      reply.payload.proof &&
      reply.payload.capturedAmountVnd !== reply.payload.proof.amountVnd
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['payload', 'proof', 'amountVnd'],
        message: 'Proof must match captured amount',
      });
    }
  });

export type ValidatedSagaReplyEnvelope = z.infer<typeof sagaReplyEnvelopeSchema>;

/** Producer compatibility shape. Consumers should use the validated discriminant. */
export interface SagaReplyEnvelope {
  readonly replyId: string;
  readonly commandId: string;
  readonly correlationId: string;
  readonly sagaId: string;
  readonly sagaStep: SagaCommandStep;
  readonly replyType: SagaReplyType;
  readonly status: SagaReplyStatus;
  readonly code?: string;
  readonly timestamp: string;
  readonly payload: Record<string, unknown>;
}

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
