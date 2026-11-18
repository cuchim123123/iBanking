import { Inject, Injectable, Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
} from '@ibanking/contracts';
import {
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type PaymentRepositoryPort,
  type PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';

interface StepRow {
  step_name: string;
  status: string;
  executed_at: Date;
}

@Injectable()
export class PaymentGrpcController {
  private readonly logger = new Logger(PaymentGrpcController.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepo: PaymentRepositoryPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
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
        created_at_iso: new Date().toISOString(),
        completed_at_iso: '',
        terms_version: payment.termsVersion,
        recipient_email: payment.recipientEmail,
      });
    } catch (err) {
      this.logger.error(`Error in getPayment: ${(err as Error).message}`);
      callback({
        code: grpc.status.INTERNAL,
        message: (err as Error).message,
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

      const steps = await this.uow.read<StepRow>(
        `SELECT step_name, status, executed_at
         FROM payment_saga_steps
         WHERE saga_id = $1
         ORDER BY executed_at ASC`,
        [paymentId],
      );

      callback(null, {
        payment_id: payment.id,
        status: payment.status,
        steps: steps.map((s) => ({
          step_name: s.step_name,
          status: s.status,
          executed_at_iso: s.executed_at.toISOString(),
        })),
      });
    } catch (err) {
      this.logger.error(`Error in getPaymentTimeline: ${(err as Error).message}`);
      callback({
        code: grpc.status.INTERNAL,
        message: (err as Error).message,
      });
    }
  }
}
