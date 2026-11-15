import { Body, Controller, HttpCode, Post, UseFilters, UseGuards } from '@nestjs/common';
import { callbackSchema, type Callback } from '@ibanking/contracts/settlement';
import { ApiErrorFilter, apiError } from '@ibanking/runtime/http-errors';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  ReceiveUniversityOutcomeCommand,
  ReceiveUniversityOutcomeHandler,
} from '../../application/commands';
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
    if (!(await this.handler.execute(new ReceiveUniversityOutcomeCommand(body)))) {
      throw apiError(409, 'OUTCOME_CONFLICT', 'Evidence does not match the Banking operation');
    }
  }
}
