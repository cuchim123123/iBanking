import { DomainInvariantViolation } from '../errors/domain-error';

const STUDENT_ID_MAX_LENGTH = 64;
const STUDENT_ID_REGEX = /^\S+$/;

function normalizeStudentId(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * StudentId Value Object representing a normalized University student identifier (MSSV).
 * Enforces 1..64 non-whitespace characters and normalizes to uppercase.
 * Owned exclusively by the University Tuition bounded context.
 */
export class StudentId {
  private readonly _value: string;

  private constructor(value: string) {
    this._value = value;
  }

  public static create(raw: string): StudentId {
    if (!raw || typeof raw !== 'string') {
      throw new DomainInvariantViolation('StudentId must be a non-empty string');
    }
    const normalized = normalizeStudentId(raw);
    if (
      normalized.length === 0 ||
      normalized.length > STUDENT_ID_MAX_LENGTH ||
      !STUDENT_ID_REGEX.test(normalized)
    ) {
      throw new DomainInvariantViolation(
        `StudentId must be 1..${STUDENT_ID_MAX_LENGTH} non-whitespace characters`,
      );
    }
    return new StudentId(normalized);
  }

  public static from(raw: string): StudentId {
    return StudentId.create(raw);
  }

  get value(): string {
    return this._value;
  }

  public equals(other: StudentId | string): boolean {
    const compare = other instanceof StudentId ? other._value : normalizeStudentId(other);
    return this._value === compare;
  }

  public toString(): string {
    return this._value;
  }

  public toJSON(): string {
    return this._value;
  }
}
