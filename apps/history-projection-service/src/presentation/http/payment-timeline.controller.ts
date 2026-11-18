import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { paymentTimelineResponseSchema, type PaymentTimelineResponse } from '@ibanking/contracts';
import { apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PaymentTimelineHandler } from '../../projection/application/queries/payment-timeline.handler';
import { paymentIdParamSchema } from './dto/payment-history.dto';

@Controller('api/v1/payments')
@UseGuards(JwtAuthGuard)
export class PaymentTimelineController {
  constructor(private readonly timelines: PaymentTimelineHandler) {}

  @Get(':paymentId/timeline')
  async timeline(
    @CurrentUser() payerId: string,
    @Param('paymentId', new ZodValidationPipe(paymentIdParamSchema, 'Invalid payment identifier'))
    paymentId: string,
  ): Promise<PaymentTimelineResponse> {
    const result = await this.timelines.execute(payerId, paymentId);
    if (!result) {
      throw apiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    }
    return paymentTimelineResponseSchema.parse(result);
  }
}
