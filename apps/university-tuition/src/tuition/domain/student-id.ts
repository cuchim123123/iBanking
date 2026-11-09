import { DomainInvariantViolation } from './domain-error';

/**
 * StudentId Value Object representing a normalized University student identifier (MSSV).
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
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > 64) {
      throw new DomainInvariantViolation(
        `StudentId must be between 1 and 64 characters, received length ${trimmed.length}`,
      );
    }
    return new StudentId(trimmed);
  }

  public static from(raw: string): StudentId {
    return StudentId.create(raw);
  }

  get value(): string {
    return this._value;
  }

  public equals(other: StudentId | string): boolean {
    const compare = typeof other === 'string' ? other.trim() : other._value;
    return this._value.toLowerCase() === compare.toLowerCase();
  }

  public toString(): string {
    return this._value;
  }

  public toJSON(): string {
    return this._value;
  }
}
