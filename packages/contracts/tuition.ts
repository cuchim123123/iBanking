import { z } from 'zod';
import { positiveVndAmountSchema } from './vnd-amount';

export const STUDENT_ID_MAX_LENGTH = 64;
export const STUDENT_ID_REGEX = /^\S+$/;

export function normalizeStudentId(raw: string): string {
  return raw.trim().toUpperCase();
}

export const studentIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(STUDENT_ID_MAX_LENGTH)
  .regex(STUDENT_ID_REGEX)
  .transform((value) => value.toUpperCase());

export const normalizedUuidSchema = z.uuid().transform((value) => value.toLowerCase());

export const tuitionLookupSchema = z.object({
  studentId: studentIdSchema,
  fullName: z.string().trim().min(1),
  obligationId: normalizedUuidSchema,
  version: z.string().min(1),
  amountVnd: positiveVndAmountSchema,
  status: z.enum(['OPEN', 'PAID']),
});

import { utcMicrosecondIsoSchema } from './timestamps';

function tuitionEventSchema<T extends string, P extends z.ZodTypeAny>(eventType: T, payload: P) {
  return z.strictObject({
    eventId: z.uuid(),
    schemaVersion: z.literal(1),
    eventType: z.literal(eventType),
    aggregateType: z.literal('TuitionObligation'),
    aggregateId: normalizedUuidSchema,
    aggregateVersion: z.number().int().positive(),
    occurredAtUs: utcMicrosecondIsoSchema,
    correlationId: z.string().min(1).max(128).optional(),
    payload,
  });
}

export const tuitionObligationIssuedPayloadSchema = z.strictObject({
  obligationId: normalizedUuidSchema,
  mssv: studentIdSchema,
  amountVnd: positiveVndAmountSchema,
  version: z.string().min(1),
  status: z.enum(['OPEN', 'PAID']),
  tuitionVersion: z.number().int().positive(),
  updatedAt: utcMicrosecondIsoSchema,
});

export const tuitionConfirmationQueuedPayloadSchema = z.strictObject({
  obligationId: normalizedUuidSchema,
  mssv: studentIdSchema.optional(),
  paymentId: z.uuid(),
  bankId: z.string().min(1),
  tuitionStatus: z.literal('CONFIRMING'),
  tuitionVersion: z.number().int().positive(),
  acceptUntil: utcMicrosecondIsoSchema,
});

export const tuitionObligationSettledPayloadSchema = z.strictObject({
  obligationId: normalizedUuidSchema,
  mssv: studentIdSchema,
  paymentId: z.uuid(),
  bankId: z.string().min(1),
  settlementId: z.uuid(),
  amountVnd: positiveVndAmountSchema,
  tuitionStatus: z.literal('PAID'),
  tuitionVersion: z.number().int().positive(),
  settledAt: utcMicrosecondIsoSchema,
});

export const tuitionConfirmationOutcomePayloadSchema = z.strictObject({
  obligationId: normalizedUuidSchema,
  mssv: studentIdSchema.optional(),
  paymentId: z.uuid(),
  bankId: z.string().min(1),
  code: z.string().min(1).max(64),
  tuitionVersion: z.number().int().positive(),
  recordedAt: utcMicrosecondIsoSchema,
});

export const tuitionDomainEventSchema = z.discriminatedUnion('eventType', [
  tuitionEventSchema('tuition.obligation.issued.v1', tuitionObligationIssuedPayloadSchema),
  tuitionEventSchema('tuition.confirmation.queued.v1', tuitionConfirmationQueuedPayloadSchema),
  tuitionEventSchema('tuition.obligation.settled.v1', tuitionObligationSettledPayloadSchema),
  tuitionEventSchema('tuition.confirmation.rejected.v1', tuitionConfirmationOutcomePayloadSchema),
  tuitionEventSchema('tuition.confirmation.closed.v1', tuitionConfirmationOutcomePayloadSchema),
]);
export type TuitionDomainEvent = z.infer<typeof tuitionDomainEventSchema>;
export type TuitionEventType = TuitionDomainEvent['eventType'];

export type TuitionLookup = z.infer<typeof tuitionLookupSchema>;

export function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer ([^\s]+)$/i.exec(header ?? '')?.[1];
}
