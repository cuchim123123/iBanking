import {
  normalizedUuidSchema,
  positiveVndAmountSchema,
  studentIdSchema,
} from '@ibanking/contracts';
import { z } from 'zod';

export const adminStudentIdParamSchema = studentIdSchema;

export const obligationTargetSchema = z.strictObject({
  obligationId: normalizedUuidSchema,
  version: z.string().trim().min(1),
});

export const setStudentObligationSchema = z.strictObject({
  amountVnd: positiveVndAmountSchema,
  expected: obligationTargetSchema.nullable(),
});

export const tuitionDurabilityQuerySchema = z.object({
  paymentId: normalizedUuidSchema.optional(),
});

export type SetStudentObligationDto = z.infer<typeof setStudentObligationSchema>;
export type ObligationTargetDto = z.infer<typeof obligationTargetSchema>;
export type TuitionDurabilityQueryDto = z.infer<typeof tuitionDurabilityQuerySchema>;
