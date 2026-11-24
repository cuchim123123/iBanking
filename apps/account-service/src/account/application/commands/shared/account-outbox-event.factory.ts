import type { Account, FundReservation } from '../../../domain';
import type { AccountOutboxPort } from '../../ports/account.ports';

type AccountOutboxMessage = Parameters<AccountOutboxPort['append']>[0];

export const AccountOutboxEventFactory = {
  fundsReserved(account: Account, reservation: FundReservation): AccountOutboxMessage {
    return {
      aggregateType: 'Account',
      aggregateId: account.id,
      eventType: 'banking.account.funds-reserved.v1',
      topic: 'banking.account.events.v1',
      partitionKey: account.customerId,
      payload: {
        accountId: account.id,
        customerId: account.customerId,
        paymentId: reservation.id,
        amountVnd: reservation.amountVnd.toString(),
        resultingPostedVnd: account.postedBalanceVnd.toString(),
        resultingReservedVnd: account.reservedVnd.toString(),
        resultingAvailableVnd: account.availableBalanceVnd.toString(),
        expiresAt: reservation.expiresAt.toISOString(),
      },
    };
  },

  fundsCaptured(
    account: Account,
    paymentId: string,
    capturedAmountVnd: bigint,
    now: Date,
  ): AccountOutboxMessage {
    return {
      aggregateType: 'Account',
      aggregateId: account.id,
      eventType: 'banking.account.funds-captured.v1',
      topic: 'banking.account.events.v1',
      partitionKey: account.customerId,
      payload: {
        accountId: account.id,
        customerId: account.customerId,
        paymentId,
        amountVnd: capturedAmountVnd.toString(),
        resultingPostedVnd: account.postedBalanceVnd.toString(),
        resultingReservedVnd: account.reservedVnd.toString(),
        resultingAvailableVnd: account.availableBalanceVnd.toString(),
        capturedAt: now.toISOString(),
      },
    };
  },

  fundsReleased(
    account: Account,
    paymentId: string,
    releasedAmountVnd: bigint,
    reason: string,
    now: Date,
  ): AccountOutboxMessage {
    return {
      aggregateType: 'Account',
      aggregateId: account.id,
      eventType: 'banking.account.funds-released.v1',
      topic: 'banking.account.events.v1',
      partitionKey: account.customerId,
      payload: {
        accountId: account.id,
        customerId: account.customerId,
        paymentId,
        amountVnd: releasedAmountVnd.toString(),
        reason,
        resultingPostedVnd: account.postedBalanceVnd.toString(),
        resultingReservedVnd: account.reservedVnd.toString(),
        resultingAvailableVnd: account.availableBalanceVnd.toString(),
        releasedAt: now.toISOString(),
      },
    };
  },
};
