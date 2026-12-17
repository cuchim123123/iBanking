import { Money } from '../../../domain';
import type {
  AccountSettlementUnitOfWork,
  AccountReservationTransaction,
} from '../../ports/account-settlement.port';
import { AccountOutboxEventFactory } from '../shared/account-outbox-event.factory';
import type {
  CaptureReservationCommand,
  CaptureReservationResult,
} from './capture-reservation.command';

export class CaptureReservationHandler {
  constructor(
    private readonly uow: AccountSettlementUnitOfWork,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  execute(command: CaptureReservationCommand): Promise<CaptureReservationResult> {
    return this.uow.transaction((tx) => captureReservation(command, tx, this.newId, this.now()));
  }
}

export async function captureReservation(
  command: CaptureReservationCommand,
  tx: AccountReservationTransaction,
  newId: () => string,
  now: Date,
): Promise<CaptureReservationResult> {
  const requestedAmount = Money.from(command.amountVnd, 'amountVnd');
  if (requestedAmount.isZero()) {
    return {
      result: 'INVALID_AMOUNT',
      capturedAmountVnd: 0n,
      capturedAtIso: '',
    };
  }

  const scope = await tx.lockByReservation(command.paymentId);
  if (!scope) {
    return {
      result: 'RESERVATION_NOT_FOUND',
      capturedAmountVnd: 0n,
      capturedAtIso: '',
    };
  }

  const { account, reservation } = scope;
  reservation.assertOwner({ accountId: command.accountId, paymentId: command.paymentId });

  const outcome = account.captureForPayment({
    reservation,
    requestedAmount,
    operationId: newId(),
    now,
  });

  if (outcome.kind === 'AMOUNT_MISMATCH') {
    return { result: 'AMOUNT_MISMATCH', capturedAmountVnd: 0n, capturedAtIso: '' };
  }
  if (outcome.kind === 'ALREADY_CAPTURED') {
    return {
      result: 'ALREADY_CAPTURED',
      capturedAmountVnd: outcome.capturedAmountVnd,
      capturedAtIso: outcome.capturedAtIso,
    };
  }
  if (outcome.kind === 'RESERVATION_RELEASED') {
    return {
      result: 'RESERVATION_RELEASED',
      capturedAmountVnd: 0n,
      capturedAtIso: '',
    };
  }

  await tx.updateAccount(account);
  await tx.updateReservation(outcome.reservation);
  await tx.recordOperation(outcome.operation);
  await tx.appendAccountEvent(
    AccountOutboxEventFactory.fundsCaptured(
      account,
      command.paymentId,
      outcome.capturedAmountVnd,
      now,
    ),
  );

  return {
    result: 'SUCCESS',
    capturedAmountVnd: outcome.capturedAmountVnd,
    capturedAtIso: outcome.capturedAtIso,
  };
}
