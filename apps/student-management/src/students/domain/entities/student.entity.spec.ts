import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { Student } from './student.entity';

describe('Student domain aggregate', () => {
  it('normalizes MSSV and enforces invariant bounds on creation', () => {
    const student = Student.create({
      mssv: ' demo001 ',
      fullName: '  Demo Student  ',
      faculty: ' Software Engineering ',
    });

    expect(student.mssv).toBe('DEMO001');
    expect(student.fullName).toBe('Demo Student');
    expect(student.faculty).toBe('Software Engineering');
    expect(student.enrollmentStatus).toBe('ACTIVE');
    expect(student.studentVersion).toBe(1);

    expect(() => Student.create({ mssv: '   ', fullName: 'Missing MSSV' })).toThrow(
      DomainInvariantViolation,
    );
    expect(() => Student.create({ mssv: 'DEMO001', fullName: '   ' })).toThrow(
      DomainInvariantViolation,
    );
  });

  it('tracks versioned updates and differentiates profile edits vs status changes', () => {
    const student = Student.create({
      mssv: '522H0001',
      fullName: 'Nguyen Van A',
      faculty: 'IT',
    });

    expect(student.updateProfile({ fullName: 'Nguyen Van A' })).toEqual({
      changed: false,
      eventType: null,
    });
    expect(student.studentVersion).toBe(1);

    expect(student.updateProfile({ fullName: 'Nguyen Van An' })).toEqual({
      changed: true,
      eventType: 'student.profile-updated.v1',
    });
    expect(student.studentVersion).toBe(2);

    expect(student.updateProfile({ enrollmentStatus: 'SUSPENDED' })).toEqual({
      changed: true,
      eventType: 'student.status-changed.v1',
    });
    expect(student.studentVersion).toBe(3);
    expect(student.enrollmentStatus).toBe('SUSPENDED');
  });
});
