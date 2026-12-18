import { Inject, Injectable } from '@nestjs/common';
import { studentPageResponseSchema, studentProfileSchema } from '@ibanking/contracts/student';
import { SERVICE_CONFIG, type TuitionConfig } from '@ibanking/runtime/config';
import type {
  StudentDirectoryPage,
  StudentDirectoryLookupResult,
  StudentDirectoryPort,
} from '../../application/ports/external/student-directory.port';
import type { StudentId } from '../../domain/student-id';

const STUDENT_SYNC_PAGE_SIZE = 500;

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
      return profile.mssv === studentId.value
        ? { kind: 'found', profile }
        : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async listPage(options: {
    updatedAfter?: string;
    afterMssv?: string;
  }): Promise<StudentDirectoryPage> {
    try {
      const url = new URL('/v1/students', this.config.STUDENT_BASE_URL);
      url.searchParams.set('limit', String(STUDENT_SYNC_PAGE_SIZE));
      if (options?.updatedAfter) {
        url.searchParams.set('updatedAfter', options.updatedAfter);
      }
      if (options.afterMssv) url.searchParams.set('afterMssv', options.afterMssv);
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
        signal: AbortSignal.timeout(this.config.STUDENT_TIMEOUT_MS),
        redirect: 'error',
      });

      if (!response.ok) {
        await response.body?.cancel();
        return { kind: 'unavailable' };
      }
      const parsed = studentPageResponseSchema.parse(await response.json());
      if (
        parsed.items.length > STUDENT_SYNC_PAGE_SIZE ||
        (parsed.nextCursor !== null && parsed.nextCursor !== parsed.items.at(-1)?.mssv)
      )
        return { kind: 'unavailable' };
      return { kind: 'ok', profiles: parsed.items, nextCursor: parsed.nextCursor };
    } catch {
      return { kind: 'unavailable' };
    }
  }
}
