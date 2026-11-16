import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';

const ready = z.object({ status: z.literal('ok') });

@Injectable()
export class TuitionHealthClient {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  async checkReadiness(): Promise<void> {
    const response = await fetch(new URL('/health/ready', this.config.TUITION_BASE_URL), {
      signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('University is unavailable');
    }
    ready.parse(await response.json());
  }
}
