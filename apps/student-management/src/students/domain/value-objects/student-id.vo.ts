import {
  normalizeStudentId,
  STUDENT_ID_MAX_LENGTH,
  STUDENT_ID_REGEX,
} from '@ibanking/contracts/tuition';
import { DomainInvariantViolation } from '../errors/domain-error';

/**
 * Value Object representing a validated and canonically normalized Student ID (MSSV).
 */
export class StudentId {
  private constructor(private readonly raw: string) {}

  static from(input: string): StudentId {
    const normalized = normalizeStudentId(input);
    if (
      !normalized ||
      normalized.length > STUDENT_ID_MAX_LENGTH ||
      !STUDENT_ID_REGEX.test(normalized)
    ) {
      throw new DomainInvariantViolation(
        `Student ID (MSSV) must be 1–${STUDENT_ID_MAX_LENGTH} non-whitespace characters`,
      );
    }
    return new StudentId(normalized);
  }

  get value(): string {
    return this.raw;
  }

  equals(other: StudentId): boolean {
    return this.raw === other.raw;
  }

  toString(): string {
    return this.raw;
  }
}
