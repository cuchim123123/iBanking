import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { RedrivePaymentOutcomeCommand } from '../../application/commands/redrive-payment-outcome/redrive-payment-outcome.command';
import {
  RedrivePaymentOutcomeHandler,
  RedriveRequestConflict,
} from '../../application/commands/redrive-payment-outcome/redrive-payment-outcome.handler';
import { ReconciliationOperatorGuard } from './reconciliation-operator.guard';

const redriveBody = z.strictObject({
  requestId: z.uuid(),
  paymentId: z.uuid(),
  actor: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(1000),
});

@Controller('api/v1/reconciliation/redrive/payment')
@UseGuards(AdminAuthGuard, ReconciliationOperatorGuard)
export class PaymentOutcomeRedriveController {
  constructor(private readonly redrive: RedrivePaymentOutcomeHandler) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async execute(@Body(new ZodValidationPipe(redriveBody)) input: z.infer<typeof redriveBody>) {
    try {
      return await this.redrive.execute(
        new RedrivePaymentOutcomeCommand(
          input.requestId,
          input.paymentId,
          input.actor,
          input.reason,
        ),
      );
    } catch (error) {
      if (error instanceof RedriveRequestConflict) {
        throw apiError(409, 'REDRIVE_REQUEST_CONFLICT', error.message);
      }
      throw error;
    }
  }
}
