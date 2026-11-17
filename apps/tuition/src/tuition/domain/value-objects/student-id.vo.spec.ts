import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { StudentId } from './student-id.vo';

describe('StudentId Value Object (University Domain)', () => {
  it('creates and normalizes a valid student MSSV to uppercase without outer whitespace', () => {
    const student = StudentId.from('  b20dccn001  ');
    expect(student.value).toBe('B20DCCN001');
    expect(student.toString()).toBe('B20DCCN001');
  });

  it('rejects empty, whitespace-only, embedded-whitespace, or oversized MSSV with DomainInvariantViolation', () => {
    expect(() => StudentId.create('')).toThrow(DomainInvariantViolation);
    expect(() => StudentId.create('   ')).toThrow(DomainInvariantViolation);
    expect(() => StudentId.create('DEMO 001')).toThrow(DomainInvariantViolation);
    expect(() => StudentId.create('A'.repeat(65))).toThrow(DomainInvariantViolation);
  });

  it('normalizes both sides to uppercase for equality checks', () => {
    const s1 = StudentId.from('B20DCCN001');
    const s2 = StudentId.from('b20dccn001');

    expect(s1.equals(s2)).toBe(true);
    expect(s1.equals('  b20dccn001  ')).toBe(true);
    expect(s1.equals('B20DCCN002')).toBe(false);
    expect(s1.equals('')).toBe(false);
  });
});
