import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { tuitionLookupSchema } from '@ibanking/contracts/tuition';
import { operationStatusSchema } from '@ibanking/contracts/settlement';
import { studentFullNameSchema } from '@ibanking/contracts/student';
import type { UniversityClientPort } from '../../application/ports/payment.ports';

import type {
  UniversityGatewayPort,
  UniversityObservation,
} from '../../application/ports/university-gateway.port';
import type { UniversityRequest } from '../../domain/university-evidence';

const missingSchema = z.object({
  code: z.enum(['STUDENT_NOT_FOUND', 'OBLIGATION_NOT_FOUND']),
});

@Injectable()
export class HttpUniversityClientAdapter implements UniversityClientPort, UniversityGatewayPort {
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
  ): ReturnType<UniversityClientPort['lookupObligation']> {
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
            const name = studentFullNameSchema.safeParse(parsed.data.fullName);
            const beneficiaryName =
              name.success && name.data !== parsed.data.studentId ? name.data : null;
            return {
              kind: 'found',
              obligation: {
                studentId: parsed.data.studentId,
                beneficiaryName,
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

  submitPayment({ paymentId, body }: UniversityRequest): Promise<UniversityObservation> {
    return this.putConfirmation(paymentId, '', body);
  }

  closePayment({ paymentId, body }: UniversityRequest): Promise<UniversityObservation> {
    return this.putConfirmation(paymentId, '/closure', body);
  }

  inquirePayment(paymentId: string): Promise<UniversityObservation | null> {
    return this.runBounded(async () => {
      const response = await fetch(this.confirmationUrl(paymentId), {
        headers: { authorization: 'Bearer ' + this.bankPartnerToken },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      return this.readObservation(response);
    });
  }

  private putConfirmation(
    paymentId: string,
    suffix: '' | '/closure',
    body: UniversityRequest['body'],
  ): Promise<UniversityObservation> {
    return this.runBounded(async () => {
      const response = await fetch(this.confirmationUrl(paymentId, suffix), {
        method: 'PUT',
        headers: {
          authorization: 'Bearer ' + this.bankPartnerToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
      return this.readObservation(response);
    });
  }

  private confirmationUrl(paymentId: string, suffix = ''): URL {
    const path =
      '/v1/banks/' +
      encodeURIComponent(this.partnerBankId) +
      '/tuition-confirmations/' +
      encodeURIComponent(paymentId) +
      suffix;
    return new URL(path, this.baseUrl);
  }

  private async readObservation(response: Response): Promise<UniversityObservation> {
    if (response.status === 409) {
      await response.body?.cancel();
      return { outcome: 'UNRESOLVED' };
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('University confirmation request failed with status ' + response.status);
    }
    return operationStatusSchema.parse(await response.json());
  }
}
