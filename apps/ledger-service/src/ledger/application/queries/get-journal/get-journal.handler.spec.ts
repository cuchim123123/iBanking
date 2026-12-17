import { describe, expect, it, vi } from 'vitest';
import type { JournalReadPort, JournalReadView } from '../../ports/journal-read.port';
import { GetJournalHandler } from './get-journal.handler';

describe('GetJournalHandler', () => {
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const journalId = '22222222-2222-4222-8222-222222222222';
  const payerAccountId = '33333333-3333-4333-8333-333333333333';
  const clearingAccountId = '00000000-0000-4000-8000-000000000001';

  it('returns formatted journal details when journal exists', async () => {
    const journal: JournalReadView = {
      journalId,
      paymentId,
      operation: 'CAPTURE',
      postedAtIso: '2026-11-18T12:00:00.000Z',
      entries: [
        { accountId: payerAccountId, signedAmountVnd: '-500000' },
        { accountId: clearingAccountId, signedAmountVnd: '500000' },
      ],
    };

    const mockRepo: JournalReadPort = {
      findByPaymentId: vi.fn().mockResolvedValue(journal),
    };

    const handler = new GetJournalHandler(mockRepo);
    const result = await handler.execute({ paymentId });

    expect(result).not.toBeNull();
    expect(result?.journalId).toBe(journalId);
    expect(result?.paymentId).toBe(paymentId);
    expect(result?.operation).toBe('CAPTURE');
    expect(result?.entries).toHaveLength(2);
  });

  it('returns null when journal does not exist', async () => {
    const mockRepo: JournalReadPort = {
      findByPaymentId: vi.fn().mockResolvedValue(null),
    };

    const handler = new GetJournalHandler(mockRepo);
    const result = await handler.execute({ paymentId });

    expect(result).toBeNull();
  });
});
