import type { JournalReadPort, JournalReadView } from '../../ports/journal-read.port';

export interface GetJournalQuery {
  readonly paymentId: string;
}

export class GetJournalHandler {
  constructor(private readonly journals: JournalReadPort) {}

  execute(query: GetJournalQuery): Promise<JournalReadView | null> {
    return this.journals.findByPaymentId(query.paymentId);
  }
}
