import { Inject, Injectable } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import { Journal, JournalConflictError } from '../../../domain/entities/journal.entity';
import {
  LEDGER_UOW_PORT,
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

function assertMatchingCaptureJournal(
  existing: Journal,
  command: PostCaptureJournalCommand,
  clearingAccountId?: string,
): void {
  if (existing.operation !== 'CAPTURE') {
    throw new JournalConflictError(
      `Journal conflict for payment ${command.paymentId}: existing operation is ${existing.operation}, expected CAPTURE`,
    );
  }

  const debitEntry = existing.entries.find((e) => e.accountId === command.payerAccountId);
  if (!debitEntry || debitEntry.signedAmountVnd !== -command.amountVnd) {
    throw new JournalConflictError(
      `Journal conflict for payment ${command.paymentId}: existing debit leg does not match payerAccountId=${command.payerAccountId} amount=${command.amountVnd.toString()}`,
    );
  }

  if (clearingAccountId) {
    const creditEntry = existing.entries.find((e) => e.accountId === clearingAccountId);
    if (!creditEntry || creditEntry.signedAmountVnd !== command.amountVnd) {
      throw new JournalConflictError(
        `Journal conflict for payment ${command.paymentId}: existing credit leg does not match clearingAccountId=${clearingAccountId} amount=${command.amountVnd.toString()}`,
      );
    }
  }
}

@Injectable()
export class PostCaptureJournalHandler {
  constructor(
    @Inject(LEDGER_UOW_PORT)
    private readonly uow: LedgerUnitOfWorkPort,
  ) {}

  async execute(
    command: PostCaptureJournalCommand,
    repos?: Pick<LedgerUnitOfWorkRepositories, 'journals' | 'accounts'>,
  ): Promise<PostCaptureJournalResult> {
    const doWork = async ({
      journals,
      accounts,
    }: Pick<LedgerUnitOfWorkRepositories, 'journals' | 'accounts'>) => {
      const existing = await journals.findByPaymentId(command.paymentId);
      if (existing) {
        assertMatchingCaptureJournal(existing, command);
        return {
          journalId: existing.id,
          alreadyPosted: true,
          postedAtIso: existing.postedAt.toISOString(),
        };
      }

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
        const concurrentExisting = await journals.findByPaymentId(command.paymentId);
        if (!concurrentExisting) {
          throw new Error(
            `Concurrent journal insert conflict for payment ${command.paymentId}, but existing journal could not be reloaded`,
          );
        }
        assertMatchingCaptureJournal(concurrentExisting, command, clearingAccountId);
        return {
          journalId: concurrentExisting.id,
          alreadyPosted: true,
          postedAtIso: concurrentExisting.postedAt.toISOString(),
        };
      }

      return {
        journalId: journal.id,
        alreadyPosted: false,
        postedAtIso: journal.postedAt.toISOString(),
      };
    };

    if (repos) {
      return doWork(repos);
    }
    return this.uow.executeInTransaction(doWork);
  }
}
