import { Money } from '../../../domain';
import type {
  AccountSettlementUnitOfWork,
  AccountReservationTransaction,
} from '../../ports/account-settlement.port';
import { AccountOutboxEventFactory } from '../shared/account-outbox-event.factory';
import type { ReserveFundsCommand, ReserveFundsResult } from './reserve-funds.command';

export class ReserveFundsHandler {
  constructor(
    private readonly uow: AccountSettlementUnitOfWork,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  execute(command: ReserveFundsCommand): Promise<ReserveFundsResult> {
    return this.uow.transaction((tx) => reserveFunds(command, tx, this.newId, this.now()));
  }
}

export async function reserveFunds(
  command: ReserveFundsCommand,
  tx: AccountReservationTransaction,
  newId: () => string,
  now: Date,
): Promise<ReserveFundsResult> {
  const amount = Money.from(command.amountVnd, 'amountVnd');
  if (amount.isZero()) {
    return {
      result: 'INVALID_AMOUNT',
      reservationId: '',
      resultingAvailableVnd: 0n,
    };
  }

  const normalizedAccountId = command.accountId.toLowerCase();
  const { account, reservation: existingReservation } = await tx.lockByAccountAndReservation(
    normalizedAccountId,
    command.paymentId,
  );

  if (!account) {
    if (existingReservation) {
      const evaluation = existingReservation.evaluateDuplicateReserve(normalizedAccountId, amount);
      return {
        result: evaluation.kind,
        reservationId: evaluation.reservationId,
        resultingAvailableVnd: 0n,
      };
    }
    return {
      result: 'ACCOUNT_NOT_FOUND',
      reservationId: '',
      resultingAvailableVnd: 0n,
    };
  }

  const outcome = account.reserveForPayment({
    paymentId: command.paymentId,
    amount,
    existingReservation,
    operationId: newId(),
    ttlSeconds: command.ttlSeconds ?? 900,
    now,
  });

  if (outcome.kind === 'DUPLICATE') {
    return {
      result: outcome.evaluation.kind,
      reservationId: outcome.evaluation.reservationId,
      resultingAvailableVnd: account.availableBalanceVnd,
    };
  }

  if (outcome.kind === 'INSUFFICIENT_FUNDS') {
    return {
      result: 'INSUFFICIENT_FUNDS',
      reservationId: '',
      resultingAvailableVnd: outcome.availableBalanceVnd,
    };
  }

  // Persist reservation BEFORE mutating accounts so cross-account same-paymentId conflicts
  // abort cleanly via ON CONFLICT DO NOTHING without modifying balance or consumer_inbox TX state.
  const saved = await tx.insertReservation(outcome.reservation);
  if (!saved) {
    return {
      result: 'CONFLICT',
      reservationId: '',
      resultingAvailableVnd: account.availableBalanceVnd + amount.toBigInt(),
    };
  }

  await tx.updateAccount(account);
  await tx.recordOperation(outcome.operation);
  await tx.appendAccountEvent(
    AccountOutboxEventFactory.fundsReserved(account, outcome.reservation),
  );

  return {
    result: 'SUCCESS',
    reservationId: outcome.reservation.id,
    resultingAvailableVnd: account.availableBalanceVnd,
  };
}
