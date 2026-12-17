import { terminalSchema } from '@ibanking/contracts/settlement';
import { z } from 'zod';
import { RecoverUniversityOutcomeCommand } from '../../application/commands/recover-university-outcome/recover-university-outcome.command';
import { RecoverUniversityOutcomeHandler } from '../../application/commands/recover-university-outcome/recover-university-outcome.handler';
import { Inject, Injectable, Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
  RecoverUniversityOutcomeRequest,
  RecoverUniversityOutcomeResponse,
} from '@ibanking/contracts';
import { AuthoritativePaymentQueries } from '../../application/queries/authoritative-payment/authoritative-payment.queries';

const recoveryRequest = z.object({
  payment_id: z.uuid().transform((value) => value.toLowerCase()),
  exported_terminal: z
    .string()
    .max(2048)
    .transform((json, ctx) => {
      try {
        return JSON.parse(json) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Invalid exported terminal JSON' });
        return z.NEVER;
      }
    })
    .pipe(terminalSchema)
    .or(z.literal('').transform(() => undefined))
    .optional(),
  operator_redrive: z.boolean().optional(),
});

@Injectable()
export class PaymentGrpcController {
  private readonly logger = new Logger(PaymentGrpcController.name);

  constructor(
    private readonly authoritativeQueries: AuthoritativePaymentQueries,
    @Inject(RecoverUniversityOutcomeHandler)
    private readonly recoverOutcome: Pick<RecoverUniversityOutcomeHandler, 'execute'>,
  ) {}

  async recoverUniversityOutcome(
    call: grpc.ServerUnaryCall<RecoverUniversityOutcomeRequest, RecoverUniversityOutcomeResponse>,
    callback: grpc.sendUnaryData<RecoverUniversityOutcomeResponse>,
  ): Promise<void> {
    const parsed = recoveryRequest.safeParse(call.request);
    if (
      !parsed.success ||
      Boolean(parsed.data.operator_redrive) === Boolean(parsed.data.exported_terminal)
    ) {
      callback({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'Invalid University recovery request',
      });
      return;
    }
    try {
      const request = parsed.data;
      const command = new RecoverUniversityOutcomeCommand(
        request.payment_id,
        request.operator_redrive
          ? { kind: 'OPERATOR' }
          : { kind: 'EXPORT', evidence: request.exported_terminal! },
      );
      callback(null, { result: await this.recoverOutcome.execute(command) });
    } catch (error) {
      this.logger.warn('University outcome recovery failed: ' + (error as Error).message);
      callback({
        code: grpc.status.UNAVAILABLE,
        message: 'University outcome recovery unavailable',
      });
    }
  }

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
