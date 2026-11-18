import { describe, expect, it, vi } from 'vitest';
import { Journal } from '../../../domain/entities/journal.entity';
import type { JournalRepositoryPort } from '../../ports/journal.repository.port';
import type { LedgerAccountRepositoryPort } from '../../ports/ledger-account.repository.port';
import type { LedgerUnitOfWorkPort } from '../../ports/ledger-unit-of-work.port';
import { PostCaptureJournalHandler } from './post-capture-journal.handler';

describe('PostCaptureJournalHandler', () => {
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const payerAccountId = '22222222-2222-4222-8222-222222222222';
  const clearingAccountId = '00000000-0000-4000-8000-000000000001';
  const amountVnd = 800_000n;

  it('posts a new double-entry capture journal atomically and returns alreadyPosted=false', async () => {
    let savedJournal: Journal | null = null;

    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: vi.fn().mockResolvedValue(null),
      save: vi.fn(async (j) => {
        savedJournal = j;
      }),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({ journals: mockJournals, accounts: mockAccounts }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow);
    const result = await handler.execute({
      paymentId,
      payerAccountId,
      amountVnd,
    });

    expect(result.alreadyPosted).toBe(false);
    expect(result.journalId).toBeDefined();
    expect(savedJournal).not.toBeNull();
    const journal = savedJournal as unknown as Journal;
    expect(journal.isBalanced()).toBe(true);
    expect(journal.entries).toHaveLength(2);
  });

  it('returns existing journal idempotently when already posted (INV-003)', async () => {
    const existing = Journal.createCapture({
      id: 'existing-journal-id',
      paymentId,
      payerAccountId,
      clearingAccountId,
      amountVnd,
    });

    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: vi.fn().mockResolvedValue(existing),
      save: vi.fn(),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn(),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({ journals: mockJournals, accounts: mockAccounts }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow);
    const result = await handler.execute({
      paymentId,
      payerAccountId,
      amountVnd,
    });

    expect(result.alreadyPosted).toBe(true);
    expect(result.journalId).toBe('existing-journal-id');
    expect(mockJournals.save).not.toHaveBeenCalled();
  });

  it('throws an error if TUITION_POSTING clearing account is not found', async () => {
    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: vi.fn().mockResolvedValue(null),
      save: vi.fn(),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(null),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({ journals: mockJournals, accounts: mockAccounts }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow);
    await expect(
      handler.execute({
        paymentId,
        payerAccountId,
        amountVnd,
      }),
    ).rejects.toThrow('TUITION_POSTING clearing account missing in ledger');
  });
});
