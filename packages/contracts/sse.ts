import { z } from 'zod';
import { normalizedUuidSchema } from './tuition';
import { nonNegativeVndAmountSchema, positiveVndAmountSchema } from './vnd-amount';

export const SSE_EVENT_NAMES = {
  READY: 'stream.ready',
  PAYMENT_UPDATED: 'payment.updated',
  BALANCE_UPDATED: 'balance.updated',
} as const;

export const publicPaymentStatusEnum = z.enum([
  'PENDING_OTP',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
]);
export type PublicPaymentStatus = z.infer<typeof publicPaymentStatusEnum>;

export const otpDeliveryStatusEnum = z.enum(['REQUESTED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN']);
export type OtpDeliveryState = z.infer<typeof otpDeliveryStatusEnum>;

export const payerSeqSchema = z.string().regex(/^(?:0|[1-9][0-9]*)$/);

export const sseReadyPayloadSchema = z.strictObject({
  payerId: normalizedUuidSchema,
  lastEventId: payerSeqSchema,
  mode: z.enum(['kafka', 'fallback']),
  connectedAt: z.string().min(1),
});
export type SseReadyPayload = z.infer<typeof sseReadyPayloadSchema>;

export const ssePaymentUpdatedPayloadSchema = z.strictObject({
  paymentId: normalizedUuidSchema,
  invoiceId: normalizedUuidSchema,
  status: publicPaymentStatusEnum,
  deliveryStatus: otpDeliveryStatusEnum,
  amountVnd: positiveVndAmountSchema,
  payerSeq: payerSeqSchema,
  failureCode: z.string().optional(),
  otpExpiresAt: z.string().min(1).optional(),
  completedAt: z.string().min(1).optional(),
});
export type SsePaymentUpdatedPayload = z.infer<typeof ssePaymentUpdatedPayloadSchema>;

export const sseBalanceUpdatedPayloadSchema = z.strictObject({
  postedBalanceVnd: nonNegativeVndAmountSchema,
  availableBalanceVnd: nonNegativeVndAmountSchema,
  payerSeq: payerSeqSchema,
  updatedAt: z.string().min(1),
});
export type SseBalanceUpdatedPayload = z.infer<typeof sseBalanceUpdatedPayloadSchema>;

export type SseServerEvent =
  | {
      id: string;
      event: typeof SSE_EVENT_NAMES.READY;
      data: SseReadyPayload;
    }
  | {
      id: string;
      event: typeof SSE_EVENT_NAMES.PAYMENT_UPDATED;
      data: SsePaymentUpdatedPayload;
    }
  | {
      id: string;
      event: typeof SSE_EVENT_NAMES.BALANCE_UPDATED;
      data: SseBalanceUpdatedPayload;
    };
