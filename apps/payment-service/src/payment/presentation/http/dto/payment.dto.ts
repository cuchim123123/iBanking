import { z } from 'zod';
import { normalizedUuidSchema, studentIdSchema } from '@ibanking/contracts/tuition';

export const initiatePaymentSchema = z.strictObject({
  invoiceId: normalizedUuidSchema,
  studentId: studentIdSchema,
  acceptedTermsVersion: z.string().trim().min(1).max(64),
});
export type InitiatePaymentDto = z.infer<typeof initiatePaymentSchema>;

export const verifyOtpSchema = z.strictObject({
  otp: z.string().regex(/^[0-9]{6}$/),
});
export type VerifyOtpDto = z.infer<typeof verifyOtpSchema>;

export const idempotencyKeySchema = z.string().trim().min(1).max(128);
export const paymentIdParamSchema = normalizedUuidSchema;
