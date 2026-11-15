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

export type TuitionLookup = z.infer<typeof tuitionLookupSchema>;

export function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer ([^\s]+)$/i.exec(header ?? '')?.[1];
}
