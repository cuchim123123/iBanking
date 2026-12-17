import { Journal } from '../../../domain/entities/journal.entity';
import type {
  LedgerUnitOfWorkPort,
  LedgerUnitOfWorkRepositories,
} from '../../ports/ledger-unit-of-work.port';
import type {
  PostCaptureJournalCommand,
  PostCaptureJournalResult,
} from './post-capture-journal.command';

export class PostCaptureJournalHandler {
  constructor(
    private readonly uow: LedgerUnitOfWorkPort,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  execute(command: PostCaptureJournalCommand): Promise<PostCaptureJournalResult> {
    return this.uow.executeInTransaction((repos) =>
      postCaptureJournal(command, repos, this.newId, this.now()),
    );
  }
}

export async function postCaptureJournal(
  command: PostCaptureJournalCommand,
  { journals, accounts }: Pick<LedgerUnitOfWorkRepositories, 'journals' | 'accounts'>,
  newId: () => string,
  now: Date,
): Promise<PostCaptureJournalResult> {
  const clearingAccountId = await accounts.findClearingAccountId('TUITION_POSTING');
  if (!clearingAccountId) {
    throw new Error('TUITION_POSTING clearing account missing in ledger');
  }

  const journalId = newId();
  const journal = Journal.createCapture({
    id: journalId,
    now,
    paymentId: command.paymentId,
    payerAccountId: command.payerAccountId,
    clearingAccountId,
    amountVnd: command.amountVnd,
  });

  const saved = await journals.save(journal);
  if (!saved) {
    const existing = await journals.findByPaymentId(command.paymentId);
    if (!existing) {
      throw new Error(
        `Concurrent journal insert conflict for payment ${command.paymentId}, but existing journal could not be reloaded`,
      );
    }
    existing.assertMatchesCapture({
      paymentId: command.paymentId,
      payerAccountId: command.payerAccountId,
      clearingAccountId,
      amountVnd: command.amountVnd,
    });
    return {
      journalId: existing.id,
      alreadyPosted: true,
      postedAtIso: existing.postedAt.toISOString(),
    };
  }

  return {
    journalId: journal.id,
    alreadyPosted: false,
    postedAtIso: journal.postedAt.toISOString(),
  };
}
