import { describe, expect, it } from 'vitest';
import { tuitionLookupSchema } from './tuition';
import { submissionSchema } from './settlement';
import { MAX_PG_BIGINT, positiveVndAmountSchema } from './vnd-amount';

describe('VND signed int64 contract validation', () => {
  it('accepts up to MAX_PG_BIGINT and rejects larger 19-digit values in both tuition lookup and submission', () => {
    const valid = MAX_PG_BIGINT.toString();
    const overflow = (MAX_PG_BIGINT + 1n).toString();
    const validUuid = '11111111-1111-4111-8111-111111111111';

    expect(positiveVndAmountSchema.safeParse(valid).success).toBe(true);
    expect(positiveVndAmountSchema.safeParse(overflow).success).toBe(false);
    expect(positiveVndAmountSchema.safeParse('0').success).toBe(false);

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
});
