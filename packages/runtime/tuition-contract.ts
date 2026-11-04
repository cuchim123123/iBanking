import { z } from 'zod';

export const studentIdSchema = z.string().trim().min(1).max(64);
export const tuitionLookupSchema = z.object({
  studentId: z.string().min(1),
  fullName: z.string().min(1),
  obligationId: z.uuid(),
  version: z.string().min(1),
  amountVnd: z.string().regex(/^[1-9][0-9]{0,18}$/),
  status: z.enum(['OPEN', 'PAID']),
});

export type TuitionLookup = z.infer<typeof tuitionLookupSchema>;

export function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer ([^\s]+)$/i.exec(header ?? '')?.[1];
}
