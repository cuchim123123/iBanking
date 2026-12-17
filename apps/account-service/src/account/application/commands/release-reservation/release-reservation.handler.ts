import type {
  AccountSettlementUnitOfWork,
  AccountReservationTransaction,
} from '../../ports/account-settlement.port';
import { AccountOutboxEventFactory } from '../shared/account-outbox-event.factory';
import type {
  ReleaseReservationCommand,
  ReleaseReservationResult,
} from './release-reservation.command';

export class ReleaseReservationHandler {
  constructor(
    private readonly uow: AccountSettlementUnitOfWork,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  execute(command: ReleaseReservationCommand): Promise<ReleaseReservationResult> {
    return this.uow.transaction((tx) => releaseReservation(command, tx, this.newId, this.now()));
  }
}

export async function releaseReservation(
  command: ReleaseReservationCommand,
  tx: AccountReservationTransaction,
  newId: () => string,
  now: Date,
): Promise<ReleaseReservationResult> {
  const scope = await tx.lockByReservation(command.paymentId);
  if (!scope) {
    return {
      result: 'RESERVATION_NOT_FOUND',
      releasedAtIso: '',
    };
  }

  const { account, reservation } = scope;
  reservation.assertOwner({
    accountId: command.accountId,
    paymentId: command.paymentId,
    amountVnd: command.amountVnd,
  });

  const outcome = account.releaseForPayment({
    reservation,
    reason: command.reason,
    operationId: newId(),
    now,
  });

  if (outcome.kind === 'ALREADY_RELEASED') {
    return { result: 'ALREADY_RELEASED', releasedAtIso: outcome.releasedAtIso };
  }
  if (outcome.kind === 'ALREADY_CAPTURED') {
    return { result: 'ALREADY_CAPTURED', releasedAtIso: '' };
  }

  await tx.updateAccount(account);
  await tx.updateReservation(outcome.reservation);
  await tx.recordOperation(outcome.operation);
  await tx.appendAccountEvent(
    AccountOutboxEventFactory.fundsReleased(
      account,
      command.paymentId,
      outcome.amountVnd,
      command.reason,
      now,
    ),
  );

  return {
    result: 'SUCCESS',
    releasedAtIso: outcome.releasedAtIso,
  };
}
