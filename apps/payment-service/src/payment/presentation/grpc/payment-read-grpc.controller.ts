import * as grpc from '@grpc/grpc-js';
import { Injectable, Logger } from '@nestjs/common';
import type {
  GetPayerWatermarkRequest,
  GetPayerWatermarkResponse,
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
  ListPaymentsByPayerRequest,
  ListPaymentsByPayerResponse,
} from '@ibanking/contracts/grpc';
import { normalizedUuidSchema, studentIdSchema } from '@ibanking/contracts/tuition';
import { z } from 'zod';
import { GetPayerWatermarkHandler } from '../../application/queries/get-payer-watermark/get-payer-watermark.handler';
import { InspectPaymentHandler } from '../../application/queries/inspect-payment/inspect-payment.handler';
import { InspectPaymentTimelineHandler } from '../../application/queries/inspect-payment-timeline/inspect-payment-timeline.handler';
import { ListPaymentHistoryHandler } from '../../application/queries/list-payment-history/list-payment-history.handler';

const payerRequest = z.object({ payer_id: normalizedUuidSchema });
const paymentRequest = z.object({
  payment_id: normalizedUuidSchema,
  payer_id: normalizedUuidSchema.or(z.literal('')).optional(),
});
const historyRequest = payerRequest
  .extend({
    before_at_iso: z.iso.datetime().or(z.literal('')).optional(),
    before_payment_id: normalizedUuidSchema.or(z.literal('')).optional(),
    limit: z.number().int().min(1).max(101),
    status: z
      .enum([
        '',
        'PENDING_OTP',
        'PROCESSING',
        'AWAITING_UNIVERSITY',
        'SUCCEEDED',
        'FAILED',
        'EXPIRED',
      ])
      .optional(),
    student_id: studentIdSchema.or(z.literal('')).optional(),
    search: z.string().trim().max(100).optional(),
  })
  .refine((request) => Boolean(request.before_at_iso) === Boolean(request.before_payment_id));

@Injectable()
export class PaymentReadGrpcController {
  private readonly logger = new Logger(PaymentReadGrpcController.name);

  constructor(
    private readonly payments: InspectPaymentHandler,
    private readonly timelines: InspectPaymentTimelineHandler,
    private readonly watermarks: GetPayerWatermarkHandler,
    private readonly history: ListPaymentHistoryHandler,
  ) {}

  getPayment(
    call: grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>,
    callback: grpc.sendUnaryData<GetPaymentResponse>,
  ) {
    return this.reply(paymentRequest, call.request, callback, async (request) => {
      const row = await this.payments.execute({
        paymentId: request.payment_id,
        payerId: request.payer_id || undefined,
      });
      return (
        row && {
          payment_id: row.paymentId,
          payer_id: row.payerId,
          account_id: row.accountId,
          obligation_id: row.obligationId,
          student_id: row.studentId ?? '',
          amount_vnd: row.amountVnd,
          status: row.status,
          failure_code: row.failureCode ?? '',
          version: row.version,
          created_at_iso: row.createdAt,
          completed_at_iso: row.completedAt ?? '',
          terms_version: row.termsVersion,
          recipient_email: row.recipientEmail,
          otp_expires_at_iso: row.otpExpiresAt ?? '',
        }
      );
    });
  }

  getPaymentTimeline(
    call: grpc.ServerUnaryCall<GetPaymentTimelineRequest, GetPaymentTimelineResponse>,
    callback: grpc.sendUnaryData<GetPaymentTimelineResponse>,
  ) {
    return this.reply(paymentRequest, call.request, callback, async (request) => {
      const row = await this.timelines.execute({
        paymentId: request.payment_id,
        payerId: request.payer_id || undefined,
      });
      return (
        row && {
          payment_id: row.paymentId,
          status: row.status,
          steps: row.steps.map((step) => ({
            step_name: step.stepName,
            status: step.status,
            executed_at_iso: step.executedAt,
          })),
        }
      );
    });
  }

  getPayerWatermark(
    call: grpc.ServerUnaryCall<GetPayerWatermarkRequest, GetPayerWatermarkResponse>,
    callback: grpc.sendUnaryData<GetPayerWatermarkResponse>,
  ) {
    return this.reply(payerRequest, call.request, callback, async (request) => ({
      last_seq: await this.watermarks.execute({ payerId: request.payer_id }),
    }));
  }

  listPaymentsByPayer(
    call: grpc.ServerUnaryCall<ListPaymentsByPayerRequest, ListPaymentsByPayerResponse>,
    callback: grpc.sendUnaryData<ListPaymentsByPayerResponse>,
  ) {
    return this.reply(historyRequest, call.request, callback, async (request) => {
      const result = await this.history.execute({
        payerId: request.payer_id,
        limit: request.limit,
        before:
          request.before_at_iso && request.before_payment_id
            ? { sortAt: request.before_at_iso, paymentId: request.before_payment_id }
            : null,
        status: request.status || undefined,
        studentId: request.student_id || undefined,
        search: request.search || undefined,
      });
      return {
        last_seq: result.lastSeq,
        items: result.rows.map((row) => ({
          payment_id: row.paymentId,
          obligation_id: row.obligationId,
          student_id: row.studentId ?? '',
          amount_vnd: row.amountVnd,
          status: row.status,
          sort_at_iso: row.sortAt,
          otp_expires_at_iso: row.otpExpiresAt ?? '',
          beneficiary_name: row.beneficiaryName ?? '',
        })),
      };
    });
  }

  private async reply<Request, Response>(
    schema: z.ZodType<Request>,
    input: unknown,
    callback: grpc.sendUnaryData<Response>,
    read: (request: Request) => Promise<Response | null>,
  ): Promise<void> {
    const request = schema.safeParse(input);
    if (!request.success) {
      callback({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid payment read request' });
      return;
    }
    try {
      const result = await read(request.data);
      if (result === null) {
        callback({ code: grpc.status.NOT_FOUND, message: 'Payment not found' });
        return;
      }
      callback(null, result);
    } catch (error) {
      this.logger.warn('Authoritative payment read failed', error);
      callback({ code: grpc.status.UNAVAILABLE, message: 'Payment read unavailable' });
    }
  }
}
