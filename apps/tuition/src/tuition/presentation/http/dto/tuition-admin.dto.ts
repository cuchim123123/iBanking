import {
  normalizedUuidSchema,
  positiveVndAmountSchema,
  studentIdSchema,
} from '@ibanking/contracts';
import { z } from 'zod';

export const adminStudentIdParamSchema = studentIdSchema;

export const setStudentObligationSchema = z.strictObject({
  amountVnd: positiveVndAmountSchema,
});

export const tuitionDurabilityQuerySchema = z.object({
  paymentId: normalizedUuidSchema.optional(),
});

export type SetStudentObligationDto = z.infer<typeof setStudentObligationSchema>;
export type TuitionDurabilityQueryDto = z.infer<typeof tuitionDurabilityQuerySchema>;
