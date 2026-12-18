import { DomainInvariantViolation } from '../errors/domain-error';

const STUDENT_ID_MAX_LENGTH = 64;
const STUDENT_ID_REGEX = /^\S+$/;

function normalizeStudentId(value: string): string {
  return value.trim().toUpperCase();
}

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
