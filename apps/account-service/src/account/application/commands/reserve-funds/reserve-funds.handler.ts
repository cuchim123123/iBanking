import { ReservationResult, uuidv7 } from '@ibanking/contracts';
import { AccountOperation, FundReservation, parseNonNegativeInt64 } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
  TransactionHandle,
} from '../../ports/account.ports';

export interface ReserveFundsCommand {
  accountId: string;
  paymentId: string;
  amountVnd: bigint | string | number;
  ttlSeconds?: number;
}

export interface ReserveFundsResult {
  result: ReservationResult;
  reservationId: string;
  resultingAvailableVnd: bigint;
}

export class ReserveFundsHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly accounts: AccountRepositoryPort,
    private readonly reservations: FundReservationRepositoryPort,
    private readonly operations: AccountOperationRepositoryPort,
    private readonly outbox: AccountOutboxPort,
  ) {}

  async execute(command: ReserveFundsCommand, tx?: TransactionHandle): Promise<ReserveFundsResult> {
    const amount = parseNonNegativeInt64(command.amountVnd, 'amountVnd');
    if (amount <= 0n) {
      return {
        result: ReservationResult.INVALID_AMOUNT,
        reservationId: '',
        resultingAvailableVnd: 0n,
      };
    }

    const normalizedAccountId = command.accountId.toLowerCase();

    const work = async (client: TransactionHandle) => {
      // 1. Canonical Lock Order: Lock target account row FIRST (accounts -> fund_reservations)
      const account = await this.accounts.findByIdForUpdate(normalizedAccountId, client);

      // 2. Lock or check FundReservation row SECOND
      const existingReservation = await this.reservations.findByIdForUpdate(
        command.paymentId,
        client,
      );
      if (existingReservation) {
        const availableVnd = account?.availableBalanceVnd ?? 0n;
        if (
          existingReservation.accountId !== normalizedAccountId ||
          existingReservation.amountVnd !== amount
        ) {
          return {
            result: ReservationResult.CONFLICT,
            reservationId: existingReservation.id,
            resultingAvailableVnd: availableVnd,
          };
        }

        if (existingReservation.status === 'CAPTURED') {
          return {
            result: ReservationResult.ALREADY_CAPTURED,
            reservationId: existingReservation.id,
            resultingAvailableVnd: availableVnd,
          };
        }

        if (existingReservation.status === 'RELEASED') {
          return {
            result: ReservationResult.ALREADY_RELEASED,
            reservationId: existingReservation.id,
            resultingAvailableVnd: availableVnd,
          };
        }

        return {
          result: ReservationResult.ALREADY_RESERVED,
          reservationId: existingReservation.id,
          resultingAvailableVnd: availableVnd,
        };
      }

      if (!account) {
        return {
          result: ReservationResult.ACCOUNT_NOT_FOUND,
          reservationId: '',
          resultingAvailableVnd: 0n,
        };
      }

      // 3. Enforce Invariant INV-001 (coverage check)
      if (!account.canCover(amount)) {
        return {
          result: ReservationResult.INSUFFICIENT_FUNDS,
          reservationId: '',
          resultingAvailableVnd: account.availableBalanceVnd,
        };
      }

      // 4. Mutate Domain Aggregate
      account.reserve(amount);
      await this.accounts.update(account, client);

      // 5. Create and persist FundReservation
      const reservation = FundReservation.create({
        id: command.paymentId,
        accountId: account.id,
        amountVnd: amount,
        ttlSeconds: command.ttlSeconds ?? 900,
      });
      await this.reservations.save(reservation, client);

      // 6. Record immutable AccountOperation audit record
      const operation = AccountOperation.create({
        id: uuidv7(),
        accountId: account.id,
        paymentId: command.paymentId,
        type: 'RESERVE',
        amountVnd: amount,
        resultingPostedVnd: account.postedBalanceVnd,
        resultingReservedVnd: account.reservedVnd,
      });
      await this.operations.record(operation, client);

      // 7. Append Outbox Event
      await this.outbox.append(
        {
          aggregateType: 'Account',
          aggregateId: account.id,
          eventType: 'banking.account.funds-reserved.v1',
          topic: 'banking.account.events.v1',
          partitionKey: account.customerId,
          payload: {
            accountId: account.id,
            customerId: account.customerId,
            paymentId: command.paymentId,
            amountVnd: amount.toString(),
            resultingAvailableVnd: account.availableBalanceVnd.toString(),
            expiresAt: reservation.expiresAt.toISOString(),
          },
        },
        client,
      );

      return {
        result: ReservationResult.SUCCESS,
        reservationId: reservation.id,
        resultingAvailableVnd: account.availableBalanceVnd,
      };
    };

    if (tx) {
      return work(tx);
    }
    return this.uow.transaction(work);
  }
}
