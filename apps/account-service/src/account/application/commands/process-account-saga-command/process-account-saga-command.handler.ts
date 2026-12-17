import { reserveFunds } from '../reserve-funds/reserve-funds.handler';
import { captureReservation } from '../capture-reservation/capture-reservation.handler';
import { releaseReservation } from '../release-reservation/release-reservation.handler';
import type {
  AccountReservationTransaction,
  AccountSettlementUnitOfWork,
} from '../../ports/account-settlement.port';
import type {
  AccountSagaReply,
  ProcessAccountSagaCommand,
} from './process-account-saga-command.command';
import { ReservationIdentityConflict } from '../../../domain/fund-reservation.entity';

export class AccountSagaIdentityConflict extends Error {}

export class ProcessAccountSagaCommandHandler {
  constructor(
    private readonly uow: AccountSettlementUnitOfWork,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  async execute(command: ProcessAccountSagaCommand): Promise<AccountSagaReply> {
    return this.uow.transaction(async (tx) => {
      const claim = await tx.inbox.claim(
        command.commandId,
        command.operation,
        command.fingerprint,
        command.legacyFingerprint,
      );
      if (claim.kind === 'CONFLICT') {
        throw new AccountSagaIdentityConflict(
          'Conflicting command fingerprint or incomplete inbox evidence',
        );
      }
      if (claim.kind === 'REPLAY') {
        if (
          claim.reply.commandId !== command.commandId ||
          claim.reply.paymentId !== command.paymentId ||
          claim.reply.operation !== command.operation
        ) {
          throw new AccountSagaIdentityConflict('Stored reply does not bind to the command');
        }
        if (claim.legacy) await assertLegacySuccess(command, claim.reply, tx);
        await tx.inbox.publish(claim.reply);
        return claim.reply;
      }

      const now = this.now();
      const identity = {
        replyId: this.newId(),
        commandId: command.commandId,
        paymentId: command.paymentId,
        recordedAt: now.toISOString(),
      };
      let reply: AccountSagaReply;
      try {
        switch (command.operation) {
          case 'RESERVE':
            reply = {
              ...identity,
              operation: 'RESERVE',
              ...(await reserveFunds(command, tx, this.newId, now)),
            };
            break;
          case 'CAPTURE':
            reply = {
              ...identity,
              operation: 'CAPTURE',
              ...(await captureReservation(command, tx, this.newId, now)),
            };
            break;
          case 'RELEASE':
            reply = {
              ...identity,
              operation: 'RELEASE',
              ...(await releaseReservation(command, tx, this.newId, now)),
            };
            break;
        }
      } catch (error) {
        if (error instanceof ReservationIdentityConflict) {
          throw new AccountSagaIdentityConflict(error.message);
        }
        throw error;
      }
      await tx.inbox.saveAndPublish(command.commandId, reply);
      return reply;
    });
  }
}

async function assertLegacySuccess(
  command: ProcessAccountSagaCommand,
  reply: AccountSagaReply,
  tx: AccountReservationTransaction,
): Promise<void> {
  const successful =
    reply.result === 'SUCCESS' ||
    (reply.operation === 'RESERVE' && reply.result === 'ALREADY_RESERVED') ||
    (reply.operation === 'CAPTURE' && reply.result === 'ALREADY_CAPTURED') ||
    (reply.operation === 'RELEASE' && reply.result === 'ALREADY_RELEASED');
  if (!successful) return;

  const scope = await tx.lockByReservation(command.paymentId);
  if (!scope)
    throw new AccountSagaIdentityConflict('Legacy cached reply lacks durable reservation evidence');
  try {
    scope.reservation.assertOwner(command);
    if (command.operation === 'CAPTURE' && reply.operation === 'CAPTURE') {
      scope.reservation.assertCapturedEvidence(reply.capturedAmountVnd, reply.capturedAtIso);
    }
    if (command.operation === 'RELEASE' && reply.operation === 'RELEASE') {
      scope.reservation.assertReleasedEvidence(command.reason, reply.releasedAtIso);
    }
  } catch (error) {
    if (error instanceof ReservationIdentityConflict)
      throw new AccountSagaIdentityConflict(error.message);
    throw error;
  }
}
