import { ReservationResult, uuidv7 } from '@ibanking/contracts';
import { FundReservation, Money } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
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
    private readonly accounts: AccountReservationPort,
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
    const { account, reservation: existingReservation } =
      await this.accounts.findByIdWithReservationForUpdate(
        normalizedAccountId,
        command.paymentId,
        client,
      );

    if (!account) {
      if (existingReservation) {
        const evaluation = existingReservation.evaluateDuplicateReserve(
          normalizedAccountId,
          amount,
        );
        return {
          result: DUPLICATE_RESERVATION_RESULT[evaluation.kind],
          reservationId: evaluation.reservationId,
          resultingAvailableVnd: 0n,
        };
      }
      return {
        result: ReservationResult.ACCOUNT_NOT_FOUND,
        reservationId: '',
        resultingAvailableVnd: 0n,
      };
    }

    const outcome = account.reserveForPayment({
      paymentId: command.paymentId,
      amount,
      existingReservation,
      operationId: uuidv7(),
      ttlSeconds: command.ttlSeconds ?? 900,
    });

    if (outcome.kind === 'DUPLICATE') {
      return {
        result: DUPLICATE_RESERVATION_RESULT[outcome.evaluation.kind],
        reservationId: outcome.evaluation.reservationId,
        resultingAvailableVnd: account.availableBalanceVnd,
      };
    }

    if (outcome.kind === 'INSUFFICIENT_FUNDS') {
      return {
        result: ReservationResult.INSUFFICIENT_FUNDS,
        reservationId: '',
        resultingAvailableVnd: outcome.availableBalanceVnd,
      };
    }

    // Persist reservation BEFORE mutating accounts so cross-account same-paymentId conflicts
    // abort cleanly via ON CONFLICT DO NOTHING without modifying balance or consumer_inbox TX state.
    const saved = await this.accounts.saveReservation(outcome.reservation, client);
    if (!saved) {
      return {
        result: ReservationResult.CONFLICT,
        reservationId: '',
        resultingAvailableVnd: account.availableBalanceVnd + amount.toBigInt(),
      };
    }

    await this.accounts.update(account, client);
    await this.operations.record(outcome.operation, client);
    await this.outbox.append(
      AccountOutboxEventFactory.fundsReserved(account, outcome.reservation),
      client,
    );

    return {
      result: ReservationResult.SUCCESS,
      reservationId: outcome.reservation.id,
      resultingAvailableVnd: account.availableBalanceVnd,
    };
  }
}
