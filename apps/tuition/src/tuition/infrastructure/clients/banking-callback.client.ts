import { Inject, Injectable } from '@nestjs/common';
import type { Callback } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import { checkRetryAfter } from '@ibanking/runtime/retry-after';
import type { CallbackPort } from '../../application/ports/external/callback.port';

@Injectable()
export class BankingCallbackClient implements CallbackPort {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: TuitionConfig) {}

  async deliver(message: Callback): Promise<void> {
    const response = await fetch(
      new URL('/internal/v1/university/tuition-outcomes', this.config.BANKING_BASE_URL),
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${this.config.TUITION_CALLBACK_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(this.config.PARTNER_HTTP_TIMEOUT_MS),
      },
    );
    await response.body?.cancel();
    checkRetryAfter(response);
    if (response.status !== 204) throw new Error('Banking did not acknowledge callback');
  }
}
