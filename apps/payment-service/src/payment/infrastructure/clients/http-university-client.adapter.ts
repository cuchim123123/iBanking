import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { tuitionLookupSchema } from '@ibanking/contracts/tuition';
import { operationStatusSchema, type Submission } from '@ibanking/contracts/settlement';
import type { PayableTuition } from '../../domain';
import type { UniversityClientPort } from '../../application/ports/payment.ports';

const missingSchema = z.object({
  code: z.enum(['STUDENT_NOT_FOUND', 'OBLIGATION_NOT_FOUND']),
});

@Injectable()
export class HttpUniversityClientAdapter implements UniversityClientPort {
  private readonly logger = new Logger(HttpUniversityClientAdapter.name);
  private readonly maxConnections: number;
  private activeRequests = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly baseUrl: string,
    private readonly partnerBankId: string,
    private readonly bankPartnerToken: string,
    private readonly timeoutMs: number = 3000,
    maxConnections: number = 16,
  ) {
    this.maxConnections = Math.max(1, Math.floor(maxConnections));
  }

  private async runBounded<T>(work: () => Promise<T>): Promise<T> {
    if (this.activeRequests >= this.maxConnections) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    this.activeRequests++;
    try {
      return await work();
    } finally {
      this.activeRequests--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  async lookupStudentTuition(
    studentId: string,
  ): Promise<
    | { kind: 'found'; tuition: unknown }
    | { kind: 'missing'; code: string }
    | { kind: 'unavailable' }
  > {
    const normalized = studentId.trim();
    return this.runBounded(async () => {
      try {
        const url = new URL(`/v1/students/${encodeURIComponent(normalized)}/tuition`, this.baseUrl);
        const res = await fetch(url, {
          headers: { authorization: `Bearer ${this.bankPartnerToken}` },
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: 'error',
        });
        if (res.status === 404) {
          const body = await res.json().catch(() => null);
          const parsed = missingSchema.safeParse(body);
          return { kind: 'missing', code: parsed.success ? parsed.data.code : 'STUDENT_NOT_FOUND' };
        }
        if (res.ok) {
          const body = await res.json();
          return { kind: 'found', tuition: body };
        }
        await res.body?.cancel();
      } catch {
        return { kind: 'unavailable' };
      }
      return { kind: 'unavailable' };
    });
  }

  async lookupObligation(
    obligationId: string,
  ): Promise<
    { kind: 'found'; obligation: PayableTuition } | { kind: 'missing' } | { kind: 'unavailable' }
  > {
    const normalized = obligationId.trim().toLowerCase();
    return this.runBounded(async () => {
      try {
        const url = new URL(`/v1/obligations/${encodeURIComponent(normalized)}`, this.baseUrl);
        const res = await fetch(url, {
          headers: { authorization: `Bearer ${this.bankPartnerToken}` },
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: 'error',
        });

        if (res.status === 404) {
          const body = await res.json().catch(() => null);
          const parsed = missingSchema.safeParse(body);
          if (parsed.success) {
            return { kind: 'missing' };
          }
        } else if (res.ok) {
          const body = await res.json();
          const parsed = tuitionLookupSchema.safeParse(body);
          if (parsed.success && parsed.data.obligationId.toLowerCase() === normalized) {
            return {
              kind: 'found',
              obligation: {
                obligationId: parsed.data.obligationId,
                amountVnd: BigInt(parsed.data.amountVnd),
                version: parsed.data.version,
                status: parsed.data.status,
              },
            };
          }
        } else {
          await res.body?.cancel();
        }
      } catch (err) {
        this.logger.warn(`lookupObligation failed for ${obligationId}: ${(err as Error).message}`);
        return { kind: 'unavailable' };
      }
      return { kind: 'unavailable' };
    });
  }

  async submitPayment(envelope: { paymentId: string; body: Submission }): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  }> {
    return this.runBounded(async () => {
      const url = new URL(
        `/v1/banks/${encodeURIComponent(this.partnerBankId)}/tuition-confirmations/${envelope.paymentId}`,
        this.baseUrl,
      );

      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${this.bankPartnerToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(envelope.body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });

      if (!res.ok) {
        if (res.status === 409) {
          const body: unknown = await res.json().catch(() => null);
          if (body && typeof body === 'object') {
            const parsed = operationStatusSchema.safeParse(body);
            if (parsed.success) {
              return {
                outcome: parsed.data.outcome,
                code: 'code' in parsed.data ? parsed.data.code : undefined,
                settlementId: 'settlementId' in parsed.data ? parsed.data.settlementId : undefined,
              };
            }
            if ('code' in body && typeof body.code === 'string') {
              if (body.code === 'TOO_EARLY') {
                return { outcome: 'QUEUED', code: 'TOO_EARLY' };
              }
              return { outcome: 'REJECTED', code: body.code };
            }
          }
        }
        await res.body?.cancel();
        throw new Error(`University submitPayment failed with status ${res.status}`);
      }

      const json = await res.json();
      const outcome = operationStatusSchema.parse(json);
      return {
        outcome: outcome.outcome,
        code: 'code' in outcome ? outcome.code : undefined,
        settlementId: 'settlementId' in outcome ? outcome.settlementId : undefined,
      };
    });
  }

  async inquirePayment(paymentId: string): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  } | null> {
    return this.runBounded(async () => {
      const url = new URL(
        `/v1/banks/${encodeURIComponent(this.partnerBankId)}/tuition-confirmations/${paymentId}`,
        this.baseUrl,
      );

      try {
        const res = await fetch(url, {
          headers: { authorization: `Bearer ${this.bankPartnerToken}` },
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: 'error',
        });

        if (res.status === 404) {
          await res.body?.cancel();
          return null;
        }

        if (!res.ok) {
          await res.body?.cancel();
          throw new Error(`University inquirePayment failed with status ${res.status}`);
        }

        const json = await res.json();
        const outcome = operationStatusSchema.parse(json);
        return {
          outcome: outcome.outcome,
          code: 'code' in outcome ? outcome.code : undefined,
          settlementId: 'settlementId' in outcome ? outcome.settlementId : undefined,
        };
      } catch (err) {
        this.logger.warn(`inquirePayment error for ${paymentId}: ${(err as Error).message}`);
        throw err;
      }
    });
  }

  async closePayment(envelope: { paymentId: string; body: unknown }): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
  }> {
    return this.runBounded(async () => {
      const url = new URL(
        `/v1/banks/${encodeURIComponent(this.partnerBankId)}/tuition-confirmations/${envelope.paymentId}/closure`,
        this.baseUrl,
      );

      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${this.bankPartnerToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(envelope.body ?? {}),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });

      if (!res.ok) {
        if (res.status === 409) {
          const body: unknown = await res.json().catch(() => null);
          if (body && typeof body === 'object' && 'code' in body && body.code === 'TOO_EARLY') {
            return {
              outcome: 'QUEUED',
              code: 'TOO_EARLY',
            };
          }
          const parsed = operationStatusSchema.safeParse(body);
          if (parsed.success) {
            return {
              outcome: parsed.data.outcome,
              code: 'code' in parsed.data ? parsed.data.code : undefined,
            };
          }
          if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string') {
            return {
              outcome: 'REJECTED',
              code: body.code,
            };
          }
        }
        await res.body?.cancel();
        throw new Error(`University closePayment failed with status ${res.status}`);
      }

      const json = await res.json();
      const outcome = operationStatusSchema.parse(json);
      return {
        outcome: outcome.outcome,
        code: 'code' in outcome ? outcome.code : undefined,
      };
    });
  }
}
