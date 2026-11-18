import { Body, Controller, HttpCode, Post, UseFilters, UseGuards } from '@nestjs/common';
import { callbackSchema, type Callback } from '@ibanking/contracts/settlement';
import { ApiErrorFilter, apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import { ReceiveUniversityOutcomeCommand } from '../../application/commands/receive-university-outcome/receive-university-outcome.command';
import { ReceiveUniversityOutcomeHandler } from '../../application/commands/receive-university-outcome/receive-university-outcome.handler';
import { UniversityCallbackGuard } from './university-callback.guard';

@Controller('internal/v1/university/tuition-outcomes')
@UseFilters(new ApiErrorFilter('flat'))
@UseGuards(UniversityCallbackGuard)
export class UniversityCallbackController {
  constructor(private readonly handler: ReceiveUniversityOutcomeHandler) {}

  @Post()
  @HttpCode(204)
  async receive(
    @Body(new ZodValidationPipe(callbackSchema, 'Invalid University evidence'))
    body: Callback,
  ): Promise<void> {
    const success = await this.handler.execute(new ReceiveUniversityOutcomeCommand(body));
    if (!success) {
      throw apiError(409, 'OUTCOME_CONFLICT', 'Evidence does not match the Banking operation');
    }
  }
}
