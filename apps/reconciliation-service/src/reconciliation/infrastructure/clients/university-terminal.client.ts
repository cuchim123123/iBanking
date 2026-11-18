import { Inject, Injectable } from '@nestjs/common';
import { operationStatusSchema, terminalPageSchema } from '@ibanking/contracts/settlement';
import { SERVICE_CONFIG, type ReconciliationConfig } from '@ibanking/runtime/config';
import type { UniversityTerminalExportPort } from '../../application/ports/clients/university-terminal-export.port';

@Injectable()
export class UniversityTerminalClient implements UniversityTerminalExportPort {
  constructor(
    @Inject(SERVICE_CONFIG)
    private readonly config: ReconciliationConfig,
  ) {}

  async read(cursor: string | null) {
    const url = new URL(
      `/v1/banks/${encodeURIComponent(this.config.PARTNER_BANK_ID)}/tuition-confirmations`,
      this.config.TUITION_BASE_URL,
    );
    url.searchParams.set('limit', '100');
    if (cursor) {
      url.searchParams.set('cursor', cursor);
    }

    const response = await fetch(url, {
      headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
      redirect: 'error',
      signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`University export returned HTTP ${response.status}`);
    }

    return terminalPageSchema.parse(await response.json());
  }

  async inquire(paymentId: string) {
    const url = new URL(
      `/v1/banks/${encodeURIComponent(this.config.PARTNER_BANK_ID)}/tuition-confirmations/${paymentId}`,
      this.config.TUITION_BASE_URL,
    );

    const response = await fetch(url, {
      headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
      redirect: 'error',
      signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
    });

    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`University inquiry returned HTTP ${response.status}`);
    }

    const json = await response.json();
    const outcome = operationStatusSchema.parse(json);
    return {
      outcome: outcome.outcome,
      code: 'code' in outcome ? outcome.code : undefined,
      settlementId: 'settlementId' in outcome ? outcome.settlementId : undefined,
    };
  }

  async close(paymentId: string, submission?: unknown) {
    const url = new URL(
      `/v1/banks/${encodeURIComponent(this.config.PARTNER_BANK_ID)}/tuition-confirmations/${paymentId}/closure`,
      this.config.TUITION_BASE_URL,
    );

    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(submission ?? {}),
      redirect: 'error',
      signal: AbortSignal.timeout(this.config.TUITION_TIMEOUT_MS),
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`University closure returned HTTP ${response.status}`);
    }

    const json = await response.json();
    const outcome = operationStatusSchema.parse(json);
    return {
      outcome: outcome.outcome,
      code: 'code' in outcome ? outcome.code : undefined,
    };
  }
}
