import { z } from 'zod';
import { normalizedUuidSchema } from './tuition';
import { positiveVndAmountSchema } from './vnd-amount';

export const submissionSchema = z.strictObject({
  obligationId: normalizedUuidSchema,
  expectedVersion: z.string().min(1),
  amountVnd: positiveVndAmountSchema,
  currency: z.literal('VND'),
  acceptUntil: z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString()),
});

const identity = {
  bankId: z.string().min(1),
  paymentId: z.uuid(),
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
};
const terminal = { ...identity, recordedAt: z.iso.datetime() };

export const terminalSchema = z.discriminatedUnion('outcome', [
  z.object({ ...terminal, outcome: z.literal('ACCEPTED'), settlementId: z.uuid() }),
  z.object({
    ...terminal,
    outcome: z.literal('REJECTED'),
    code: z.enum(['ALREADY_PAID', 'OBLIGATION_CHANGED', 'OBLIGATION_NOT_FOUND', 'INELIGIBLE']),
  }),
  z.object({
    ...terminal,
    outcome: z.literal('CLOSED'),
    code: z.literal('ACCEPTANCE_WINDOW_ELAPSED'),
  }),
]);

export const operationStatusSchema = z.union([
  terminalSchema,
  z.object({ ...identity, outcome: z.literal('QUEUED'), acceptUntil: z.iso.datetime() }),
]);

export const callbackSchema = z.strictObject({ eventId: z.uuid(), result: terminalSchema });
export const terminalPageSchema = z.strictObject({
  items: z.array(terminalSchema).max(100),
  nextCursor: z.string().min(1).max(512).nullable(),
});

export const incrementalTerminalPageSchema = terminalPageSchema.extend({
  resumeCursor: z.string().min(1).max(512),
});

export type Submission = z.infer<typeof submissionSchema>;
export type TerminalResult = z.infer<typeof terminalSchema>;
export type OperationStatus = z.infer<typeof operationStatusSchema>;
export type Callback = z.infer<typeof callbackSchema>;
