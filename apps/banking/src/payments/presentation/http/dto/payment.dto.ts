import { z } from 'zod';
import { studentIdSchema } from '@ibanking/contracts/tuition';
import { apiError } from '@ibanking/runtime/http-errors';

export const initiatePaymentSchema = z.strictObject({
  invoiceId: z.uuid(),
  studentId: studentIdSchema,
  acceptedTermsVersion: z.string().min(1).max(64),
});
export type InitiatePaymentDto = z.infer<typeof initiatePaymentSchema>;

export const verifyOtpSchema = z.strictObject({
  otp: z.string().regex(/^[0-9]{6}$/),
});
export type VerifyOtpDto = z.infer<typeof verifyOtpSchema>;

export const idempotencyKeySchema = z.string().min(1).max(128);
export const paymentIdParamSchema = z.uuid();

export const historyLimitQuerySchema = z.union([
  z.undefined().transform(() => 20),
  z.coerce.number().int().min(1).max(100),
]);

const cursorPatternSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256);

const positionSchema = z.strictObject({
  postedAt: z.iso.datetime(),
  paymentId: z.uuid(),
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
