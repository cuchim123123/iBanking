import { Inject, Injectable } from '@nestjs/common';
import { studentListResponseSchema, studentProfileSchema } from '@ibanking/contracts/student';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import type {
  StudentDirectoryListResult,
  StudentDirectoryLookupResult,
  StudentDirectoryPort,
} from '../../application/ports/external/student-directory.port';
import type { StudentId } from '../../domain/student-id';

@Injectable()
export class StudentDirectoryClient implements StudentDirectoryPort {
  constructor(@Inject(SERVICE_CONFIG) private readonly config: TuitionConfig) {}

  async findByMssv(studentId: StudentId): Promise<StudentDirectoryLookupResult> {
    try {
      const url = new URL(
        `/v1/students/${encodeURIComponent(studentId.value)}`,
        this.config.STUDENT_BASE_URL,
      );
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
        signal: AbortSignal.timeout(this.config.STUDENT_TIMEOUT_MS),
        redirect: 'error',
      });

      if (response.status === 404) {
        await response.body?.cancel();
        return { kind: 'not_found' };
      }
      if (!response.ok) {
        await response.body?.cancel();
        return { kind: 'unavailable' };
      }
      const profile = studentProfileSchema.parse(await response.json());
      return { kind: 'found', profile };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async listAll(options?: { updatedAfter?: string }): Promise<StudentDirectoryListResult> {
    try {
      const url = new URL('/v1/students', this.config.STUDENT_BASE_URL);
      if (options?.updatedAfter) {
        url.searchParams.set('updatedAfter', options.updatedAfter);
      }
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
        signal: AbortSignal.timeout(this.config.STUDENT_TIMEOUT_MS),
        redirect: 'error',
      });

      if (!response.ok) {
        await response.body?.cancel();
        return { kind: 'unavailable' };
      }
      const parsed = studentListResponseSchema.parse(await response.json());
      return { kind: 'ok', profiles: parsed.items };
    } catch {
      return { kind: 'unavailable' };
    }
  }
}
