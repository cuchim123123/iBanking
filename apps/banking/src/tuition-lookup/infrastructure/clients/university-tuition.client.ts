import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SERVICE_CONFIG, type BankingConfig } from '@ibanking/runtime/config';
import { normalizeStudentId, tuitionLookupSchema } from '@ibanking/contracts/tuition';
import type { TuitionReadPort, TuitionResult } from '../../application/ports/tuition-read.port';

const missing = z.object({ code: z.enum(['STUDENT_NOT_FOUND', 'OBLIGATION_NOT_FOUND']) });

@Injectable()
export class UniversityTuitionClient implements TuitionReadPort {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: BankingConfig) {}

  lookup(studentId: string): Promise<TuitionResult> {
    const normalized = normalizeStudentId(studentId);
    return this.fetchObligation(
      `/v1/students/${encodeURIComponent(normalized)}/tuition`,
      'studentId',
      normalized,
    );
  }

  lookupObligation(obligationId: string): Promise<TuitionResult> {
    const normalized = obligationId.trim().toLowerCase();
    return this.fetchObligation(
      '/v1/obligations/' + encodeURIComponent(normalized),
      'obligationId',
      normalized,
    );
  }

  private async fetchObligation(
    path: string,
    field: 'studentId' | 'obligationId',
    value: string,
  ): Promise<TuitionResult> {
    try {
      const response = await fetch(new URL(path, this.config.UNIVERSITY_BASE_URL), {
        headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
        signal: AbortSignal.timeout(this.config.UNIVERSITY_TIMEOUT_MS),
        redirect: 'error',
      });

      if (response.status === 404) {
        const result = missing.safeParse(await response.json());
        if (result.success) return { kind: 'missing', code: result.data.code };
      } else if (response.ok) {
        const obligation = tuitionLookupSchema.parse(await response.json());
        if (obligation[field] === value) return { kind: 'found', obligation };
      } else {
        await response.body?.cancel();
      }
    } catch {
      return { kind: 'unavailable' };
    }
    return { kind: 'unavailable' };
  }
}
