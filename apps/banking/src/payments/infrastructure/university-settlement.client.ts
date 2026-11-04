import { Inject, Injectable } from '@nestjs/common';
import { operationStatusSchema } from '../../../../../packages/contracts/settlement';
import { SERVICE_CONFIG, type BankingConfig } from '../../../../../packages/runtime/config';
import { UniversityTuitionClient } from '../../tuition-lookup/infrastructure/university-tuition.client';
import type { Dispatch, UniversitySettlementPort } from '../application/ports/settlement.ports';

@Injectable()
export class UniversitySettlementClient implements UniversitySettlementPort {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: BankingConfig,
    private readonly tuition: UniversityTuitionClient) {}

  lookupObligation(obligationId: string) {
    return this.tuition.lookupObligation(obligationId);
  }

  async resolve(dispatch: Dispatch) {
    const base = new URL(`/v1/banks/${encodeURIComponent(this.config.PARTNER_BANK_ID)}/tuition-confirmations/${dispatch.paymentId}`,
      this.config.UNIVERSITY_BASE_URL);
    const headers = { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` };
    const inquire = await fetch(base, {
      headers, redirect: 'error', signal: AbortSignal.timeout(this.config.UNIVERSITY_TIMEOUT_MS),
    });
    const current = inquire.ok ? operationStatusSchema.parse(await inquire.json()) : null;
    if (!inquire.ok) {
      await inquire.body?.cancel();
      if (inquire.status !== 404) throw new Error('University inquiry unavailable');
    }
    if (current) {
      this.checkIdentity(dispatch, current);
      if (current.outcome !== 'QUEUED') return current;
    }
    const due = Date.now() >= dispatch.acceptUntil.getTime();
    if (!due && current) return current;
    if (due) base.pathname += '/closure';
    const response = await fetch(base, {
      method: 'PUT', redirect: 'error', headers: { ...headers, 'content-type': 'application/json' },
      body: dispatch.payload, signal: AbortSignal.timeout(this.config.UNIVERSITY_TIMEOUT_MS),
    });
    if (!response.ok) {
      if (due && response.status === 409) {
        const body: unknown = await response.json();
        if (typeof body === 'object' && body !== null && 'code' in body && body.code === 'TOO_EARLY') return null;
      } else {
        await response.body?.cancel();
      }
      throw new Error('University operation unavailable or conflicted');
    }
    const outcome = operationStatusSchema.parse(await response.json());
    this.checkIdentity(dispatch, outcome);
    return outcome;
  }

  private checkIdentity(dispatch: Dispatch, result: ReturnType<typeof operationStatusSchema.parse>) {
    if (result.bankId !== this.config.PARTNER_BANK_ID || result.paymentId !== dispatch.paymentId ||
        result.requestFingerprint !== dispatch.requestFingerprint) {
      throw new Error('University returned evidence for a different operation');
    }
  }
}
