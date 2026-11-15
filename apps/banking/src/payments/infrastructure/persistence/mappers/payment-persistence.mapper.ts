import type { Prisma } from '@prisma/client-banking';
import { z } from 'zod';
import { positiveVndAmountSchema } from '@ibanking/contracts/vnd-amount';
import type { AuthorizationResult } from '../../../application/ports/transactions/payment-authorization.unit-of-work.port';
import type { Pending } from '../../../application/shared/payment.types';

const paymentErrorSchema = z.enum([
  'INVALID_TERMS_VERSION',
  'INVOICE_NOT_FOUND',
  'WALLET_NOT_FOUND',
  'INVOICE_ALREADY_PAID',
  'IDEMPOTENCY_KEY_CONFLICT',
  'INSUFFICIENT_FUNDS',
  'RATE_LIMITED',
  'DEPENDENCY_UNAVAILABLE',
  'PAYMENT_NOT_FOUND',
  'PAYMENT_ALREADY_FINALIZED',
  'OTP_INVALID',
  'OTP_EXPIRED',
  'OTP_ATTEMPTS_EXCEEDED',
]);

const storedPendingSchema = z.strictObject({
  paymentId: z.uuid(),
  status: z.literal('PENDING_OTP'),
  amountVnd: positiveVndAmountSchema,
  otpExpiresAt: z.iso.datetime(),
  deliveryStatus: z.literal('REQUESTED'),
});

const storedAuthorizationSchema = z.union([
  z.strictObject({
    paymentId: z.uuid(),
    status: z.literal('PROCESSING'),
  }),
  z.strictObject({
    error: paymentErrorSchema,
  }),
]);

export function parseStoredPending(value: unknown): Pending {
  const parsed = storedPendingSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error('Corrupted initiated operation response in operations');
  }
  return parsed.data;
}

export function parseStoredAuthorization(value: unknown): AuthorizationResult {
  const parsed = storedAuthorizationSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error('Corrupted verification operation response in operations');
  }
  return parsed.data;
}

export function toPendingJson(pending: Pending): Prisma.InputJsonObject {
  return {
    paymentId: pending.paymentId,
    status: pending.status,
    amountVnd: pending.amountVnd,
    otpExpiresAt: pending.otpExpiresAt,
    deliveryStatus: pending.deliveryStatus,
  };
}
