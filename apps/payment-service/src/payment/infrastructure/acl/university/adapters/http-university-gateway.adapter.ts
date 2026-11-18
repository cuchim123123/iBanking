import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Submission } from '@ibanking/contracts/settlement';
import {
  UNIVERSITY_CLIENT_PORT,
  type UniversityClientPort,
} from '../../../../application/ports/payment.ports';
import type { PayableTuition } from '../../../../domain';
import type { UniversitySettlementDecision } from '../models/university-settlement-decision.model';
import { UniversitySettlementTranslator } from '../mappers/university-settlement.translator';
import type { UniversityGatewayPort } from '../ports/university-gateway.port';

@Injectable()
export class HttpUniversityGatewayAdapter implements UniversityGatewayPort {
  constructor(
    @Inject(UNIVERSITY_CLIENT_PORT)
    private readonly client: UniversityClientPort,
  ) {}

  async lookupObligation(
    obligationId: string,
  ): Promise<
    { kind: 'found'; obligation: PayableTuition } | { kind: 'missing' } | { kind: 'unavailable' }
  > {
    return this.client.lookupObligation(obligationId);
  }

  async submitTuitionSettlement(input: {
    paymentId: string;
    obligationId: string;
    obligationVersion: string;
    amountVnd: bigint;
    acceptUntil: Date;
  }): Promise<UniversitySettlementDecision> {
    // 1. Pre-flight inquiry: if this payment already has an authoritative terminal outcome
    // (e.g. prior attempt succeeded but network dropped before client received HTTP response),
    // return that verified decision immediately without risking false conflict or duplicate submission.
    try {
      const existing = await this.client.inquirePayment(input.paymentId);
      if (existing) {
        if (existing.outcome === 'ACCEPTED' || existing.outcome === 'QUEUED') {
          return UniversitySettlementTranslator.translate(existing);
        }
        if (existing.outcome === 'REJECTED' || existing.outcome === 'CLOSED') {
          return UniversitySettlementTranslator.translate(existing);
        }
      }
    } catch {
      // Inquiry transient failure or not supported: proceed to submit
    }

    const envelope: Submission = {
      obligationId: input.obligationId,
      expectedVersion: input.obligationVersion,
      amountVnd: input.amountVnd.toString(),
      currency: 'VND',
      acceptUntil: input.acceptUntil.toISOString(),
    };

    const raw = await this.client.submitPayment({
      paymentId: input.paymentId,
      body: envelope,
    });

    // 2. Critical verification for ALREADY_PAID:
    // If University returns ALREADY_PAID (via 409 or REJECTED), verify whether
    // this payment itself was the one that settled it, distinguishing an idempotent retry
    // from a genuinely conflicting payment!
    if (raw.outcome === 'REJECTED' && raw.code === 'ALREADY_PAID') {
      try {
        const verifyInquire = await this.client.inquirePayment(input.paymentId);
        if (verifyInquire && verifyInquire.outcome === 'ACCEPTED') {
          // Idempotent retry: this payment itself actually succeeded at University!
          return UniversitySettlementTranslator.translate(verifyInquire);
        }
        if (
          verifyInquire &&
          (verifyInquire.outcome === 'REJECTED' || verifyInquire.outcome === 'CLOSED')
        ) {
          // Authoritative matching business evidence: University explicitly rejected/closed THIS payment!
          return UniversitySettlementTranslator.translate(verifyInquire);
        }
        // If 404 (!verifyInquire) or QUEUED:
        // A 404 does NOT prove rejection per architecture spec (proposal-hold-first-async-tuition.md).
        // It could be read replica lag or async pipeline latency at University.
        // It MUST return PENDING_ASYNC so the hold is strictly retained while awaiting resolution!
        return {
          outcome: 'PENDING_ASYNC',
          code: 'UNRESOLVED_ALREADY_PAID',
          rawEvidenceHash: createHash('sha256').update(JSON.stringify(raw)).digest('hex'),
        };
      } catch {
        // Inquiry failed during ALREADY_PAID verification:
        // Under INV-001, we CANNOT release funds while outcome is ambiguous!
        // Return PENDING_ASYNC so hold remains protected and runner retries inquiry.
        return {
          outcome: 'PENDING_ASYNC',
          code: 'UNRESOLVED_ALREADY_PAID',
          rawEvidenceHash: createHash('sha256').update(JSON.stringify(raw)).digest('hex'),
        };
      }
    }

    return UniversitySettlementTranslator.translate(raw);
  }

  async inquireTuitionSettlement(paymentId: string): Promise<UniversitySettlementDecision | null> {
    const raw = await this.client.inquirePayment(paymentId);
    if (!raw) return null;
    return UniversitySettlementTranslator.translate(raw);
  }

  async closeTuitionSettlement(input: {
    paymentId: string;
    obligationId: string;
    obligationVersion: string;
    amountVnd: bigint;
    acceptUntil: Date;
  }): Promise<UniversitySettlementDecision> {
    const envelope: Submission = {
      obligationId: input.obligationId,
      expectedVersion: input.obligationVersion,
      amountVnd: input.amountVnd.toString(),
      currency: 'VND',
      acceptUntil: input.acceptUntil.toISOString(),
    };

    const raw = await this.client.closePayment({
      paymentId: input.paymentId,
      body: envelope,
    });

    return UniversitySettlementTranslator.translate(raw);
  }
}
