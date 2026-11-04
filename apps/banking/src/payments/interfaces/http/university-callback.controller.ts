import { Body, Controller, Headers, HttpCode, Inject, Post, UseFilters } from '@nestjs/common';
import { callbackSchema } from '../../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../../packages/runtime/config';
import { ApiErrorFilter, apiError } from '../../../../../../packages/runtime/http-errors';
import { validPartnerToken } from '../../../../../../packages/runtime/partner-identity';
import { ReceiveUniversityOutcomeCommand } from '../../application/commands/receive-university-outcome/receive-university-outcome.command';
import { ReceiveUniversityOutcomeHandler } from '../../application/commands/receive-university-outcome/receive-university-outcome.handler';

@Controller('internal/v1/university/tuition-outcomes')
@UseFilters(new ApiErrorFilter('flat'))
export class UniversityCallbackController {
  constructor(private readonly handler: ReceiveUniversityOutcomeHandler,
    @Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  @Post()
  @HttpCode(204)
  async receive(@Headers('authorization') auth: string | undefined, @Body() body: unknown): Promise<void> {
    if (!validPartnerToken(auth, this.config.UNIVERSITY_CALLBACK_TOKEN)) {
      throw apiError(401, 'UNAUTHENTICATED', 'University credentials required');
    }
    const parsed = callbackSchema.safeParse(body);
    if (!parsed.success) throw apiError(400, 'VALIDATION_ERROR', 'Invalid University evidence');
    if (!await this.handler.execute(new ReceiveUniversityOutcomeCommand(parsed.data))) {
      throw apiError(409, 'OUTCOME_CONFLICT', 'Evidence does not match the Banking operation');
    }
  }
}
