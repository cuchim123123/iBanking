import type { LedgerUnitOfWorkPort } from '../../ports/ledger-unit-of-work.port';
import { postCaptureJournal } from '../post-capture-journal/post-capture-journal.handler';
import { JournalConflictError } from '../../../domain/entities/journal.entity';
import type {
  LedgerSagaReply,
  ProcessLedgerSagaCommand,
} from './process-ledger-saga-command.command';

export class LedgerCommandConflict extends Error {}

export class ProcessLedgerSagaCommandHandler {
  constructor(
    private readonly uow: LedgerUnitOfWorkPort,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  execute(command: ProcessLedgerSagaCommand): Promise<LedgerSagaReply> {
    return this.uow.executeInTransaction(async (tx) => {
      const claim = await tx.inbox.claim(
        command.commandId,
        command.fingerprint,
        command.legacyFingerprint,
      );
      if (claim.kind === 'CONFLICT')
        throw new LedgerCommandConflict('Conflicting Ledger command or incomplete inbox evidence');

      try {
        if (claim.kind === 'REPLAY') {
          const { reply } = claim;
          if (reply.commandId !== command.commandId || reply.paymentId !== command.paymentId) {
            throw new LedgerCommandConflict('Stored reply does not bind to the Ledger command');
          }
          if (claim.legacy) {
            const journal = await tx.journals.findByPaymentId(command.paymentId);
            if (
              !journal ||
              journal.id !== reply.journalId ||
              journal.postedAt.getTime() !== Date.parse(reply.postedAtIso)
            ) {
              throw new LedgerCommandConflict('Legacy reply lacks matching journal evidence');
            }
            const clearingAccountId = await tx.accounts.findClearingAccountId('TUITION_POSTING');
            if (!clearingAccountId) throw new Error('Missing tuition clearing account');
            journal.assertMatchesCapture({ ...command, clearingAccountId });
          }
          await tx.inbox.publish(reply);
          return reply;
        }

        const now = this.now();
        const result = await postCaptureJournal(command, tx, this.newId, now);
        const reply = {
          ...result,
          replyId: this.newId(),
          commandId: command.commandId,
          paymentId: command.paymentId,
          recordedAt: now.toISOString(),
        };
        await tx.inbox.saveAndPublish(command.commandId, reply);
        return reply;
      } catch (error) {
        if (error instanceof JournalConflictError) throw new LedgerCommandConflict(error.message);
        throw error;
      }
    });
  }
}
