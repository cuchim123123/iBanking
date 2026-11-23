import { ReservationResult, uuidv7 } from '@ibanking/contracts';
import { AccountOperation, FundReservation, Money } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
  TransactionHandle,
} from '../../ports/account.ports';
import { AccountOutboxEventFactory } from '../shared/account-outbox-event.factory';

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

const DUPLICATE_RESERVATION_RESULT: Record<
  ReturnType<FundReservation['evaluateDuplicateReserve']>['kind'],
  ReservationResult
> = {
  CONFLICT: ReservationResult.CONFLICT,
  ALREADY_CAPTURED: ReservationResult.ALREADY_CAPTURED,
  ALREADY_RELEASED: ReservationResult.ALREADY_RELEASED,
  ALREADY_RESERVED: ReservationResult.ALREADY_RESERVED,
};

export class ReserveFundsHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly accounts: AccountRepositoryPort,
    private readonly reservations: FundReservationRepositoryPort,
    private readonly operations: AccountOperationRepositoryPort,
    private readonly outbox: AccountOutboxPort,
  ) {}

  async execute(command: ReserveFundsCommand): Promise<ReserveFundsResult> {
    return this.uow.transaction((client) => this.executeWithinTransaction(command, client));
  }

  async executeWithinTransaction(
    command: ReserveFundsCommand,
    client: TransactionHandle,
  ): Promise<ReserveFundsResult> {
    const amount = Money.from(command.amountVnd, 'amountVnd');
    if (amount.isZero()) {
      return {
        result: ReservationResult.INVALID_AMOUNT,
        reservationId: '',
        resultingAvailableVnd: 0n,
      };
    }

    const normalizedAccountId = command.accountId.toLowerCase();

    // 1. Canonical Lock Order: Lock target account row FIRST (accounts -> fund_reservations)
    const account = await this.accounts.findByIdForUpdate(normalizedAccountId, client);

    // 2. Lock or check FundReservation row SECOND via domain aggregate
    const existingReservation = await this.reservations.findByIdForUpdate(
      command.paymentId,
      client,
    );
    if (existingReservation) {
      const evaluation = existingReservation.evaluateDuplicateReserve(normalizedAccountId, amount);
      return {
        result: DUPLICATE_RESERVATION_RESULT[evaluation.kind],
        reservationId: evaluation.reservationId,
        resultingAvailableVnd: account?.availableBalanceVnd ?? 0n,
      };
    }

    if (!account) {
      return {
        result: ReservationResult.ACCOUNT_NOT_FOUND,
        reservationId: '',
        resultingAvailableVnd: 0n,
      };
    }

    // 3. Tell Account Aggregate to reserve atomically (enforces INV-001)
    if (!account.tryReserve(amount.toBigInt())) {
      return {
        result: ReservationResult.INSUFFICIENT_FUNDS,
        reservationId: '',
        resultingAvailableVnd: account.availableBalanceVnd,
      };
    }
    await this.accounts.update(account, client);

    // 4. Create and persist FundReservation
    const reservation = FundReservation.create({
      id: command.paymentId,
      accountId: account.id,
      amountVnd: amount.toBigInt(),
      ttlSeconds: command.ttlSeconds ?? 900,
    });
    await this.reservations.save(reservation, client);

    // 5. Record immutable AccountOperation audit record & append Outbox Event
    const operation = AccountOperation.create({
      id: uuidv7(),
      accountId: account.id,
      paymentId: command.paymentId,
      type: 'RESERVE',
      amountVnd: amount.toBigInt(),
      resultingPostedVnd: account.postedBalanceVnd,
      resultingReservedVnd: account.reservedVnd,
    });
    await this.operations.record(operation, client);
    await this.outbox.append(AccountOutboxEventFactory.fundsReserved(account, reservation), client);

    return {
      result: ReservationResult.SUCCESS,
      reservationId: reservation.id,
      resultingAvailableVnd: account.availableBalanceVnd,
    };
  }
}
