import { reserveAccountFunds } from '../../../../../../../tests/support/fund-reservation-fixture';
import { describe, expect, it } from 'vitest';
import { Account } from '../../../domain';
import { AccountOutboxEventFactory } from './account-outbox-event.factory';

describe('AccountOutboxEventFactory', () => {
  it('emits complete posted, reserved, and available balance triples for reserve, capture, and release', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 10_000_000n,
    });
    const reservation = reserveAccountFunds(account, 1_500_000n);

    const reservedEvt = AccountOutboxEventFactory.fundsReserved(account, reservation);
    expect(reservedEvt.payload).toMatchObject({
      resultingPostedVnd: '10000000',
      resultingReservedVnd: '1500000',
      resultingAvailableVnd: '8500000',
    });

    account.captureForPayment({
      reservation,
      requestedAmount: reservation.amount,
      operationId: 'capture-1',
    });
    const capturedEvt = AccountOutboxEventFactory.fundsCaptured(
      account,
      reservation.id,
      1_500_000n,
      new Date('2026-11-25T05:00:00.000Z'),
    );
    expect(capturedEvt.payload).toMatchObject({
      resultingPostedVnd: '8500000',
      resultingReservedVnd: '0',
      resultingAvailableVnd: '8500000',
    });

    const releasedReservation = reserveAccountFunds(account, 2_000_000n);
    account.releaseForPayment({
      reservation: releasedReservation,
      reason: 'UNIVERSITY_REJECTED',
      operationId: 'release-2',
    });
    const releasedEvt = AccountOutboxEventFactory.fundsReleased(
      account,
      '44444444-4444-4444-8444-444444444444',
      2_000_000n,
      'UNIVERSITY_REJECTED',
      new Date('2026-11-25T05:01:00.000Z'),
    );
    expect(releasedEvt.payload).toMatchObject({
      resultingPostedVnd: '8500000',
      resultingReservedVnd: '0',
      resultingAvailableVnd: '8500000',
    });
  });
});
