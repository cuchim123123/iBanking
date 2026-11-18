import { Inject, Injectable } from '@nestjs/common';
import {
  JOURNAL_REPOSITORY_PORT,
  type JournalRepositoryPort,
} from '../../ports/journal.repository.port';

export interface GetJournalQuery {
  readonly paymentId: string;
}

export interface JournalEntryOutput {
  readonly accountId: string;
  readonly signedAmountVnd: string;
}

export interface GetJournalResult {
  readonly journalId: string;
  readonly paymentId: string;
  readonly operation: string;
  readonly postedAtIso: string;
  readonly entries: ReadonlyArray<JournalEntryOutput>;
}

@Injectable()
export class GetJournalHandler {
  constructor(
    @Inject(JOURNAL_REPOSITORY_PORT)
    private readonly journalRepo: JournalRepositoryPort,
  ) {}

  async execute(query: GetJournalQuery): Promise<GetJournalResult | null> {
    const journal = await this.journalRepo.findByPaymentId(query.paymentId);
    if (!journal) {
      return null;
    }

    return {
      journalId: journal.id,
      paymentId: journal.paymentId,
      operation: journal.operation,
      postedAtIso: journal.postedAt.toISOString(),
      entries: journal.entries.map((entry) => ({
        accountId: entry.accountId,
        signedAmountVnd: entry.signedAmountVnd.toString(),
      })),
    };
  }
}
