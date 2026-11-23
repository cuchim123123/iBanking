import { Injectable, Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
} from '@ibanking/contracts';
import { AuthoritativePaymentQueries } from '../../application/queries/authoritative-payment/authoritative-payment.queries';

@Injectable()
export class PaymentGrpcController {
  private readonly logger = new Logger(PaymentGrpcController.name);

  constructor(private readonly authoritativeQueries: AuthoritativePaymentQueries) {}

  async getPayment(
    call: grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>,
    callback: grpc.sendUnaryData<GetPaymentResponse>,
  ): Promise<void> {
    try {
      const paymentId = call.request.payment_id;
      const payment = await this.authoritativeQueries.getPayment(paymentId);
      if (!payment) {
        callback({
          code: grpc.status.NOT_FOUND,
          message: `Payment ${paymentId} not found`,
        });
        return;
      }

      callback(null, {
        payment_id: payment.paymentId,
        payer_id: payment.payerId,
        account_id: payment.accountId,
        obligation_id: payment.obligationId,
        student_id: payment.studentId,
        amount_vnd: payment.amountVnd,
        status: payment.status,
        failure_code: payment.failureCode,
        version: payment.version,
        created_at_iso: payment.createdAtIso,
        completed_at_iso: payment.completedAtIso,
        terms_version: payment.termsVersion,
        recipient_email: payment.recipientEmail,
      });
    } catch (err) {
      this.logger.error(`Error in getPayment: ${(err as Error).message}`);
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal error retrieving payment',
      });
    }
  }

  async getPaymentTimeline(
    call: grpc.ServerUnaryCall<GetPaymentTimelineRequest, GetPaymentTimelineResponse>,
    callback: grpc.sendUnaryData<GetPaymentTimelineResponse>,
  ): Promise<void> {
    try {
      const paymentId = call.request.payment_id;
      const timeline = await this.authoritativeQueries.getPaymentTimeline(paymentId);
      if (!timeline) {
        callback({
          code: grpc.status.NOT_FOUND,
          message: `Payment ${paymentId} not found`,
        });
        return;
      }

      callback(null, {
        payment_id: timeline.paymentId,
        status: timeline.status,
        steps: timeline.steps.map((s) => ({
          step_name: s.stepName,
          status: s.status,
          executed_at_iso: s.executedAtIso,
        })),
      });
    } catch (err) {
      this.logger.error(`Error in getPaymentTimeline: ${(err as Error).message}`);
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal error retrieving payment timeline',
      });
    }
  }
}
