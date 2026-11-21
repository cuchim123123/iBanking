import { CaptureResult, uuidv7 } from '@ibanking/contracts';
import { AccountOperation, parseNonNegativeInt64 } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
  TransactionHandle,
} from '../../ports/account.ports';

export interface CaptureReservationCommand {
  paymentId: string;
  amountVnd: bigint | string | number;
  operationReference?: string;
}

export interface CaptureReservationResult {
  result: CaptureResult;
  capturedAmountVnd: bigint;
  capturedAtIso: string;
}

export class CaptureReservationHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly accounts: AccountRepositoryPort,
    private readonly reservations: FundReservationRepositoryPort,
    private readonly operations: AccountOperationRepositoryPort,
    private readonly outbox: AccountOutboxPort,
  ) {}

  async execute(
    command: CaptureReservationCommand,
    tx?: TransactionHandle,
  ): Promise<CaptureReservationResult> {
    const requestedAmount = parseNonNegativeInt64(command.amountVnd, 'amountVnd');
    if (requestedAmount <= 0n) {
      return {
        result: CaptureResult.INVALID_AMOUNT,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    const work = async (client: TransactionHandle) => {
      // 1. Canonical Lock Order: read reservation target account, lock Account FIRST, then lock FundReservation
      const initialReservation = await this.reservations.findById(command.paymentId, client);
      if (!initialReservation) {
        return {
          result: CaptureResult.RESERVATION_NOT_FOUND,
          capturedAmountVnd: 0n,
          capturedAtIso: '',
        };
      }

      const account = await this.accounts.findByIdForUpdate(initialReservation.accountId, client);
      const reservation = await this.reservations.findByIdForUpdate(command.paymentId, client);
      if (!reservation) {
        return {
          result: CaptureResult.RESERVATION_NOT_FOUND,
          capturedAmountVnd: 0n,
          capturedAtIso: '',
        };
      }

      if (requestedAmount !== reservation.amountVnd) {
        return {
          result: CaptureResult.AMOUNT_MISMATCH,
          capturedAmountVnd: 0n,
          capturedAtIso: '',
        };
      }

      // 2. Idempotency Checks
      if (reservation.status === 'CAPTURED') {
        return {
          result: CaptureResult.ALREADY_CAPTURED,
          capturedAmountVnd: reservation.amountVnd,
          capturedAtIso: reservation.resolvedAt?.toISOString() ?? new Date().toISOString(),
        };
      }

      if (reservation.status === 'RELEASED') {
        return {
          result: CaptureResult.RESERVATION_RELEASED,
          capturedAmountVnd: 0n,
          capturedAtIso: '',
        };
      }

      if (!account) {
        throw new Error(`Account ${reservation.accountId} not found for active reservation`);
      }

      // 3. Capture funds from Account Aggregate (mutating posted and reserved)
      const captureAmount = reservation.amountVnd;
      account.capture(captureAmount);
      await this.accounts.update(account, client);

      // 4. Update Reservation Aggregate
      const now = new Date();
      reservation.capture(now);
      await this.reservations.update(reservation, client);

      // 5. Record immutable AccountOperation audit
      const operation = AccountOperation.create({
        id: uuidv7(),
        accountId: account.id,
        paymentId: command.paymentId,
        type: 'CAPTURE',
        amountVnd: captureAmount,
        resultingPostedVnd: account.postedBalanceVnd,
        resultingReservedVnd: account.reservedVnd,
        recordedAt: now,
      });
      await this.operations.record(operation, client);

      // 6. Append Outbox Event
      await this.outbox.append(
        {
          aggregateType: 'Account',
          aggregateId: account.id,
          eventType: 'banking.account.funds-captured.v1',
          topic: 'banking.account.events.v1',
          partitionKey: account.customerId,
          payload: {
            accountId: account.id,
            customerId: account.customerId,
            paymentId: command.paymentId,
            amountVnd: captureAmount.toString(),
            resultingPostedVnd: account.postedBalanceVnd.toString(),
            resultingReservedVnd: account.reservedVnd.toString(),
            capturedAt: now.toISOString(),
          },
        },
        client,
      );

      return {
        result: CaptureResult.SUCCESS,
        capturedAmountVnd: captureAmount,
        capturedAtIso: now.toISOString(),
      };
    };

    if (tx) {
      return work(tx);
    }
    return this.uow.transaction(work);
  }
}
