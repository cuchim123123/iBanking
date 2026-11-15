import { describe, expect, it } from 'vitest';
import { normalizedUuidSchema, studentIdSchema, tuitionLookupSchema } from './tuition';
import { submissionSchema } from './settlement';
import { MAX_PG_BIGINT, nonNegativeVndAmountSchema, positiveVndAmountSchema } from './vnd-amount';

describe('Shared contract validation', () => {
  it('accepts up to MAX_PG_BIGINT and rejects larger 19-digit values in both tuition lookup and submission', () => {
    const valid = MAX_PG_BIGINT.toString();
    const overflow = (MAX_PG_BIGINT + 1n).toString();
    const validUuid = '11111111-1111-4111-8111-111111111111';

    expect(positiveVndAmountSchema.safeParse(valid).success).toBe(true);
    expect(positiveVndAmountSchema.safeParse(overflow).success).toBe(false);
    expect(positiveVndAmountSchema.safeParse('0').success).toBe(false);
    expect(positiveVndAmountSchema.safeParse('0100').success).toBe(false);

    expect(nonNegativeVndAmountSchema.safeParse('0').success).toBe(true);
    expect(nonNegativeVndAmountSchema.safeParse(valid).success).toBe(true);
    expect(nonNegativeVndAmountSchema.safeParse(overflow).success).toBe(false);
    expect(nonNegativeVndAmountSchema.safeParse('00').success).toBe(false);

    expect(
      tuitionLookupSchema.safeParse({
        studentId: 'STU001',
        fullName: 'Student One',
        obligationId: validUuid,
        version: '1',
        amountVnd: overflow,
        status: 'OPEN',
      }).success,
    ).toBe(false);

    expect(
      submissionSchema.safeParse({
        obligationId: validUuid,
        expectedVersion: '1',
        amountVnd: valid,
        currency: 'VND',
        acceptUntil: '2026-12-01T00:00:00Z',
      }).success,
    ).toBe(true);
  });

  it('normalizes valid student IDs to uppercase without whitespace and lowercases UUIDs', () => {
    expect(studentIdSchema.parse(' demo001 ')).toBe('DEMO001');
    expect(studentIdSchema.safeParse('DEMO 001').success).toBe(false);
    expect(studentIdSchema.safeParse('   ').success).toBe(false);
    expect(studentIdSchema.safeParse('A'.repeat(65)).success).toBe(false);

    expect(normalizedUuidSchema.parse('F81D4FAE-7DEC-11D0-A765-00A0C91E6BF6')).toBe(
      'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    );
    expect(
      tuitionLookupSchema.parse({
        studentId: ' demo001 ',
        fullName: ' Demo Student ',
        obligationId: 'F81D4FAE-7DEC-11D0-A765-00A0C91E6BF6',
        version: '1',
        amountVnd: '500000',
        status: 'OPEN',
      }),
    ).toEqual({
      studentId: 'DEMO001',
      fullName: 'Demo Student',
      obligationId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      version: '1',
      amountVnd: '500000',
      status: 'OPEN',
    });
  });
});
