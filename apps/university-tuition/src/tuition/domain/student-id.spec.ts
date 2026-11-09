import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from './domain-error';
import { StudentId } from './student-id';

describe('StudentId Value Object (University Domain)', () => {
  it('creates and normalizes a valid student MSSV', () => {
    const student = StudentId.from('  21120001  ');
    expect(student.value).toBe('21120001');
    expect(student.toString()).toBe('21120001');
  });

  it('rejects empty or whitespace-only MSSV with DomainInvariantViolation', () => {
    expect(() => StudentId.create('')).toThrow(DomainInvariantViolation);
    expect(() => StudentId.create('   ')).toThrow(DomainInvariantViolation);
  });

  it('compares case-insensitively and trims raw strings', () => {
    const s1 = StudentId.from('B20DCCN001');
    const s2 = StudentId.from('b20dccn001');

    expect(s1.equals(s2)).toBe(true);
    expect(s1.equals('  b20dccn001  ')).toBe(true);
    expect(s1.equals('B20DCCN002')).toBe(false);
  });
});
