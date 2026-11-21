import { Inject, Injectable, Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import {
  formatUtcMicrosecondIso,
  type GetPaymentRequest,
  type GetPaymentResponse,
  type GetPaymentTimelineRequest,
  type GetPaymentTimelineResponse,
} from '@ibanking/contracts';
import {
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
} from '../../application/ports/payment.ports';

@Injectable()
export class PaymentGrpcController {
  private readonly logger = new Logger(PaymentGrpcController.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepo: PaymentRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepo: PaymentSagaRepositoryPort,
  ) {}

  async getPayment(
    call: grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>,
    callback: grpc.sendUnaryData<GetPaymentResponse>,
  ): Promise<void> {
    try {
      const paymentId = call.request.payment_id;
      const payment = await this.paymentRepo.findById(paymentId);
      if (!payment) {
        callback({
          code: grpc.status.NOT_FOUND,
          message: `Payment ${paymentId} not found`,
        });
        return;
      }

      callback(null, {
        payment_id: payment.id,
        payer_id: payment.payerId,
        account_id: payment.accountId,
        obligation_id: payment.obligationId,
        student_id: payment.studentId ?? '',
        amount_vnd: payment.amountVnd.toString(),
        status: payment.status,
        failure_code: payment.failureCode ?? '',
        version: payment.version,
        created_at_iso: formatUtcMicrosecondIso(payment.createdAt),
        completed_at_iso: payment.completedAt ? formatUtcMicrosecondIso(payment.completedAt) : '',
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
      const payment = await this.paymentRepo.findById(paymentId);
      if (!payment) {
        callback({
          code: grpc.status.NOT_FOUND,
          message: `Payment ${paymentId} not found`,
        });
        return;
      }

      const saga = await this.sagaRepo.findById(paymentId);
      const steps = saga ? saga.stepHistory : [];

      callback(null, {
        payment_id: payment.id,
        status: payment.status,
        steps: steps.map((s) => ({
          step_name: s.stepName,
          status: s.status,
          executed_at_iso: formatUtcMicrosecondIso(s.executedAt),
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
