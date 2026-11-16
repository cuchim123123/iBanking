import { positiveVndAmountSchema, studentIdSchema } from '@ibanking/contracts';
import { z } from 'zod';

export const adminStudentIdParamSchema = studentIdSchema;

export const setStudentObligationSchema = z.strictObject({
  amountVnd: positiveVndAmountSchema,
});

export type SetStudentObligationDto = z.infer<typeof setStudentObligationSchema>;
