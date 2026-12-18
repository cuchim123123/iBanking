import { z } from 'zod';
import { normalizedUuidSchema, studentIdSchema } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';
import { pageLimitQuerySchema } from '@ibanking/runtime/zod-validation.pipe';

export const paymentIdParamSchema = normalizedUuidSchema;
export const historyLimitQuerySchema = pageLimitQuerySchema(20, 100);

const optionalQueryParam = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '') return undefined;
    return value;
  }, schema.optional());

export const historyMssvQuerySchema = optionalQueryParam(studentIdSchema);

export const historyStatusQuerySchema = optionalQueryParam(
  z.enum(['PENDING_OTP', 'PROCESSING', 'AWAITING_UNIVERSITY', 'SUCCEEDED', 'FAILED', 'EXPIRED']),
);

export const historySearchQuerySchema = optionalQueryParam(z.string().trim().min(1).max(100));
export const historySearchScopeQuerySchema = optionalQueryParam(z.enum(['payment', 'profile']));

const cursorPatternSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256);

const positionSchema = z.strictObject({
  postedAt: z.iso.datetime(),
  paymentId: normalizedUuidSchema,
});

export function decodeHistoryCursor(cursor: string | undefined) {
  if (cursor === undefined) return null;
  let decoded: unknown;
  try {
    const valid = cursorPatternSchema.parse(cursor);
    decoded = JSON.parse(Buffer.from(valid, 'base64url').toString());
  } catch {
    throw apiError(400, 'VALIDATION_ERROR', 'Invalid history cursor');
  }
  const result = positionSchema.safeParse(decoded);
  if (!result.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid history cursor');
  return result.data;
}
