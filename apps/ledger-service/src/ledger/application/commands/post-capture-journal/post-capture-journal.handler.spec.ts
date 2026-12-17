import { randomUUID as journalId } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Journal, JournalConflictError } from '../../../domain/entities/journal.entity';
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
        return true;
      }),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          journals: mockJournals,
          accounts: mockAccounts,
          inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
        }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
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

  it('returns existing journal idempotently when already posted with matching parameters (INV-003)', async () => {
    const existing = Journal.createCapture({
      id: 'existing-journal-id',
      paymentId,
      payerAccountId,
      clearingAccountId,
      amountVnd,
    });

    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: vi.fn().mockResolvedValue(existing),
      save: vi.fn().mockResolvedValue(false),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          journals: mockJournals,
          accounts: mockAccounts,
          inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
        }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
    const result = await handler.execute({
      paymentId,
      payerAccountId,
      amountVnd,
    });

    expect(result.alreadyPosted).toBe(true);
    expect(result.journalId).toBe('existing-journal-id');
    expect(mockJournals.save).toHaveBeenCalledTimes(1);
    expect(mockJournals.findByPaymentId).toHaveBeenCalledTimes(1);
  });

  it('throws JournalConflictError when existing journal has different amountVnd or payerAccountId (F-25 / C5)', async () => {
    const existing = Journal.createCapture({
      id: 'existing-journal-id',
      paymentId,
      payerAccountId,
      clearingAccountId,
      amountVnd,
    });

    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: vi.fn().mockResolvedValue(existing),
      save: vi.fn().mockResolvedValue(false),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          journals: mockJournals,
          accounts: mockAccounts,
          inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
        }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
    await expect(
      handler.execute({
        paymentId,
        payerAccountId,
        amountVnd: 999_999n,
      }),
    ).rejects.toThrow(JournalConflictError);
  });

  it('reloads winner journal safely when concurrent save returns false on ON CONFLICT (F-25 / C5)', async () => {
    const winnerJournal = Journal.createCapture({
      id: 'winner-journal-id',
      paymentId,
      payerAccountId,
      clearingAccountId,
      amountVnd,
    });

    const findSpy = vi.fn().mockResolvedValueOnce(winnerJournal);

    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: findSpy,
      save: vi.fn().mockResolvedValue(false),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          journals: mockJournals,
          accounts: mockAccounts,
          inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
        }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
    const result = await handler.execute({
      paymentId,
      payerAccountId,
      amountVnd,
    });

    expect(result.alreadyPosted).toBe(true);
    expect(result.journalId).toBe('winner-journal-id');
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
        fn({
          journals: mockJournals,
          accounts: mockAccounts,
          inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
        }),
      ),
    };

    const handler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
    await expect(
      handler.execute({
        paymentId,
        payerAccountId,
        amountVnd,
      }),
    ).rejects.toThrow('TUITION_POSTING clearing account missing in ledger');
  });
});
