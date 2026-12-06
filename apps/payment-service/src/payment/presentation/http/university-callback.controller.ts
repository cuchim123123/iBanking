import { Body, Controller, HttpCode, Post, UseFilters, UseGuards } from '@nestjs/common';
import { callbackSchema, type Callback } from '@ibanking/contracts/settlement';
import { ApiErrorFilter, apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { ApplyUniversityOutcomeCommand } from '../../application/commands/apply-university-outcome/apply-university-outcome.command';
import { ApplyUniversityOutcomeHandler } from '../../application/commands/apply-university-outcome/apply-university-outcome.handler';
import { UniversityCallbackGuard } from './university-callback.guard';

@Controller('internal/v1/university/tuition-outcomes')
@UseFilters(new ApiErrorFilter('flat'))
@UseGuards(UniversityCallbackGuard)
export class UniversityCallbackController {
  constructor(private readonly handler: ApplyUniversityOutcomeHandler) {}

  @Post()
  @HttpCode(204)
  async receive(
    @Body(new ZodValidationPipe(callbackSchema, 'Invalid University evidence'))
    body: Callback,
  ): Promise<void> {
    const { eventId, result } = body;
    const applied = await this.handler.execute(
      new ApplyUniversityOutcomeCommand(result.paymentId.toLowerCase(), result, {
        kind: 'CALLBACK',
        eventId,
      }),
    );
    if (applied === 'CONFLICT' || applied === 'STALE_CLAIM') {
      throw apiError(409, 'OUTCOME_CONFLICT', 'Evidence does not match the Banking operation');
    }
  }
}
