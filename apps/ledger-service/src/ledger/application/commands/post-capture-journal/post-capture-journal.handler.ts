import { uuidv7 } from '@ibanking/contracts';
import { Journal } from '../../../domain/entities/journal.entity';
import {
  type LedgerUnitOfWorkPort,
  type LedgerUnitOfWorkRepositories,
} from '../../ports/ledger-unit-of-work.port';

export interface PostCaptureJournalCommand {
  readonly paymentId: string;
  readonly payerAccountId: string;
  readonly amountVnd: bigint;
}

export interface PostCaptureJournalResult {
  readonly journalId: string;
  readonly alreadyPosted: boolean;
  readonly postedAtIso: string;
}

export class PostCaptureJournalHandler {
  constructor(private readonly uow: LedgerUnitOfWorkPort) {}

  async execute(command: PostCaptureJournalCommand): Promise<PostCaptureJournalResult> {
    return this.uow.executeInTransaction((repos) => this.executeWithinTransaction(command, repos));
  }

  async executeWithinTransaction(
    command: PostCaptureJournalCommand,
    { journals, accounts }: Pick<LedgerUnitOfWorkRepositories, 'journals' | 'accounts'>,
  ): Promise<PostCaptureJournalResult> {
    const clearingAccountId = await accounts.findClearingAccountId('TUITION_POSTING');
    if (!clearingAccountId) {
      throw new Error('TUITION_POSTING clearing account missing in ledger');
    }

    const journalId = uuidv7();
    const journal = Journal.createCapture({
      id: journalId,
      paymentId: command.paymentId,
      payerAccountId: command.payerAccountId,
      clearingAccountId,
      amountVnd: command.amountVnd,
    });

    const saved = await journals.save(journal);
    if (saved === false) {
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
}
