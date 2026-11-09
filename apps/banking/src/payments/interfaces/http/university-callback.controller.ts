import { Body, Controller, Headers, HttpCode, Inject, Post, UseFilters } from '@nestjs/common';
import { callbackSchema, type Callback } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { ApiErrorFilter, apiError } from '@ibanking/runtime/http-errors';
import { validPartnerToken } from '@ibanking/runtime/partner-identity';
import { ZodValidationPipe } from '@ibanking/runtime/zod-validation.pipe';
import {
  ReceiveUniversityOutcomeCommand,
  ReceiveUniversityOutcomeHandler,
} from '../../application/commands';

@Controller('internal/v1/university/tuition-outcomes')
@UseFilters(new ApiErrorFilter('flat'))
export class UniversityCallbackController {
  constructor(
    private readonly handler: ReceiveUniversityOutcomeHandler,
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
  ) {}

  @Post()
  @HttpCode(204)
  async receive(
    @Headers('authorization') auth: string | undefined,
    @Body(new ZodValidationPipe(callbackSchema, 'Invalid University evidence'))
    body: Callback,
  ): Promise<void> {
    if (!validPartnerToken(auth, this.config.UNIVERSITY_CALLBACK_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'University credentials required');
    }
    if (!(await this.handler.execute(new ReceiveUniversityOutcomeCommand(body)))) {
      throw apiError(409, 'OUTCOME_CONFLICT', 'Evidence does not match the Banking operation');
    }
  }
}
