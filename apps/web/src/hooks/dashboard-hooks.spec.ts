import { describe, expect, it } from 'vitest';
import { mergeHistoryPage, type HistoryPage } from './use-payment-history';
import { parseStudentLookupInput } from './use-tuition-lookup';

describe('Dashboard hooks pure state helpers', () => {
  it('merges paginated payment history only when appending a cursor page', () => {
    const firstPage: HistoryPage = {
      items: [
        {
          paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
          invoiceId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
          amountVnd: '12000000',
          postedAt: '2026-11-15T08:00:00.000000Z',
        },
      ],
      nextCursor: 'cursor-1',
    };
    const secondPage: HistoryPage = {
      items: [
        {
          paymentId: 'b11d4fae-7dec-11d0-a765-00a0c91e6bf2',
          invoiceId: 'e81d4fae-7dec-11d0-a765-00a0c91e6bf7',
          amountVnd: '5000000',
          postedAt: '2026-11-14T08:00:00.000000Z',
        },
      ],
      nextCursor: null,
    };

    expect(mergeHistoryPage(null, firstPage)).toEqual(firstPage);
    const merged = mergeHistoryPage(firstPage, secondPage, 'cursor-1');
    expect(merged.items).toHaveLength(2);
    expect(merged.nextCursor).toBeNull();

    // Fresh reload without cursor replaces stale history cleanly.
    expect(mergeHistoryPage(merged, firstPage)).toEqual(firstPage);
  });

  it('validates and trims FormData student lookup values cleanly', () => {
    expect(parseStudentLookupInput('  52200042  ')).toBe('52200042');
    expect(() => parseStudentLookupInput(null)).toThrow('Enter a valid student ID.');
    expect(() => parseStudentLookupInput('   ')).toThrow('Enter a valid student ID.');
  });
});
