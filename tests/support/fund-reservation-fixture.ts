import { randomUUID } from 'node:crypto';
import { Account, FundReservation, Money } from '../../apps/account-service/src/account/domain';

export function reserveAccountFunds(
  account: Account,
  amountVnd: bigint,
  paymentId: string = randomUUID(),
): FundReservation {
  const result = account.reserveForPayment({
    paymentId,
    amount: Money.positive(amountVnd, 'amountVnd'),
    existingReservation: null,
    operationId: randomUUID(),
  });
  if (result.kind !== 'RESERVED') throw new Error('Could not reserve fixture funds');
  return result.reservation;
}

export function capturedReservation(reservation: FundReservation): FundReservation {
  const result = reservation.tryCapture(reservation.amount);
  if (result.kind !== 'CAPTURED') throw new Error('Expected an active fixture reservation');
  return result.reservation;
}

export function releasedReservation(reservation: FundReservation, reason: string): FundReservation {
  const result = reservation.tryRelease(reason);
  if (result.kind !== 'RELEASED') throw new Error('Expected an active fixture reservation');
  return result.reservation;
}
