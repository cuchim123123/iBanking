import { Inject, Injectable } from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import { Journal } from '../../../domain/entities/journal.entity';
import { LEDGER_UOW_PORT, type LedgerUnitOfWorkPort } from '../../ports/ledger-unit-of-work.port';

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

@Injectable()
export class PostCaptureJournalHandler {
  constructor(
    @Inject(LEDGER_UOW_PORT)
    private readonly uow: LedgerUnitOfWorkPort,
  ) {}

  async execute(command: PostCaptureJournalCommand): Promise<PostCaptureJournalResult> {
    return this.uow.executeInTransaction(async ({ journals, accounts }) => {
      const existing = await journals.findByPaymentId(command.paymentId);
      if (existing) {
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

      await journals.save(journal);

      return {
        journalId: journal.id,
        alreadyPosted: false,
        postedAtIso: journal.postedAt.toISOString(),
      };
    });
  }
}
