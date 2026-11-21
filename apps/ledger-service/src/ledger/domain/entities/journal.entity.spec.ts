import { describe, expect, it } from 'vitest';
import { Journal, JournalEntry } from './journal.entity';

describe('Journal Aggregate & JournalEntry (INV-003)', () => {
  const journalId = '11111111-1111-4111-8111-111111111111';
  const paymentId = '22222222-2222-4222-8222-222222222222';
  const payerAccountId = '33333333-3333-4333-8333-333333333333';
  const clearingAccountId = '00000000-0000-4000-8000-000000000001';
  const amountVnd = 1_500_000n;

  it('creates a balanced capture journal with exactly two complementary entries', () => {
    const journal = Journal.createCapture({
      id: journalId,
      paymentId,
      payerAccountId,
      clearingAccountId,
      amountVnd,
    });

    expect(journal.id).toBe(journalId);
    expect(journal.paymentId).toBe(paymentId);
    expect(journal.operation).toBe('CAPTURE');
    expect(journal.isBalanced()).toBe(true);

    expect(journal.entries).toHaveLength(2);
    const debit = journal.entries.find((e) => e.accountId === payerAccountId);
    const credit = journal.entries.find((e) => e.accountId === clearingAccountId);

    expect(debit?.signedAmountVnd).toBe(-1_500_000n);
    expect(credit?.signedAmountVnd).toBe(1_500_000n);
  });

  it('rejects capture with non-positive amount', () => {
    expect(() =>
      Journal.createCapture({
        id: journalId,
        paymentId,
        payerAccountId,
        clearingAccountId,
        amountVnd: 0n,
      }),
    ).toThrow('Capture amount must be strictly positive');

    expect(() =>
      Journal.createCapture({
        id: journalId,
        paymentId,
        payerAccountId,
        clearingAccountId,
        amountVnd: -500n,
      }),
    ).toThrow('Capture amount must be strictly positive');
  });

  it('rejects capture when payer and clearing account are the same', () => {
    expect(() =>
      Journal.createCapture({
        id: journalId,
        paymentId,
        payerAccountId: clearingAccountId,
        clearingAccountId,
        amountVnd,
      }),
    ).toThrow('Payer account and clearing account cannot be the same');
  });

  it('rejects journal entry with zero signed amount', () => {
    expect(
      () =>
        new JournalEntry({
          accountId: payerAccountId,
          signedAmountVnd: 0n,
          occurredAt: new Date(),
        }),
    ).toThrow('Journal entry signedAmountVnd cannot be zero');
  });

  it('reconstitutes a balanced journal successfully', () => {
    const now = new Date('2026-11-18T00:00:00Z');
    const journal = Journal.reconstitute({
      id: journalId,
      paymentId,
      operation: 'CAPTURE',
      postedAt: now,
      entries: [
        new JournalEntry({
          accountId: payerAccountId,
          signedAmountVnd: -2_000_000n,
          occurredAt: now,
        }),
        new JournalEntry({
          accountId: clearingAccountId,
          signedAmountVnd: 2_000_000n,
          occurredAt: now,
        }),
      ],
    });

    expect(journal.isBalanced()).toBe(true);
    expect(journal.postedAt).toEqual(now);
  });

  it('rejects reconstitution if entries are unbalanced or empty (F-25 / C5)', () => {
    const now = new Date('2026-11-18T00:00:00Z');
    expect(() =>
      Journal.reconstitute({
        id: journalId,
        paymentId,
        operation: 'CAPTURE',
        postedAt: now,
        entries: [
          new JournalEntry({
            accountId: payerAccountId,
            signedAmountVnd: -2_000_000n,
            occurredAt: now,
          }),
          new JournalEntry({
            accountId: clearingAccountId,
            signedAmountVnd: 1_000_000n,
            occurredAt: now,
          }),
        ],
      }),
    ).toThrow('INV-003 Violation: Reconstituted journal is not balanced');

    expect(() =>
      Journal.reconstitute({
        id: journalId,
        paymentId,
        operation: 'CAPTURE',
        postedAt: now,
        entries: [],
      }),
    ).toThrow('INV-003 Violation: Reconstituted journal is not balanced');
  });
});
